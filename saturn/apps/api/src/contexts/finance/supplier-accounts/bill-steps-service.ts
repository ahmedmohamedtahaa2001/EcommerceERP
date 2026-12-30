import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { SupplierAccountError, type BillInput, type MayPay, type SupplierAccountService } from "./service";

/**
 * Supplier bills under the approved access policy (G02): one person enters,
 * finance reviews, another approves within the limit, and someone other than
 * the approver pays. The bill is on the supplier's account only once approved.
 * The owner may do two of these alone, with a written reason that is kept.
 */

/** The setting with the largest bill an approver may approve. Null: none was set, and the owner approves every bill. */
export const APPROVAL_LIMIT = "supplier_bills.approval_limit_minor";

export interface BillDraft {
  id: string;
  supplierId: string;
  supplierName: string;
  documentNumber: string;
  totalMinor: number;
  body: BillInput;
  status: "submitted" | "reviewed" | "approved" | "returned";
  submittedBy: string | null;
  submittedAt: Date;
  reviewedBy: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionReason: string | null;
  overrideReason: string | null;
  entryId: string | null;
}

/** Who acts. `override` is the owner's exception; it needs a reason each time. */
export interface BillActor { userId: string; override: boolean }

const SELECT = `
  select d.*, s.name as supplier_name, app_member_name(d.organization_id, d.submitted_by) as submitted_name,
         app_member_name(d.organization_id, d.reviewed_by) as reviewed_name, app_member_name(d.organization_id, d.decided_by) as decided_name
    from supplier_bill_drafts d join suppliers s on s.id = d.supplier_id`;
const toDraft = (r: Record<string, unknown>): BillDraft => ({
  id: r.id as string, supplierId: r.supplier_id as string, supplierName: r.supplier_name as string, documentNumber: r.document_number as string,
  totalMinor: Number(r.total_minor), body: r.body as BillInput, status: r.status as BillDraft["status"],
  submittedBy: r.submitted_name as string | null, submittedAt: r.submitted_at as Date, reviewedBy: r.reviewed_name as string | null,
  decidedBy: r.decided_name as string | null, decidedAt: r.decided_at as Date | null, decisionReason: r.decision_reason as string | null,
  overrideReason: r.override_reason as string | null, entryId: r.entry_id as string | null,
});
const words = (value: unknown): string | null => (typeof value === "string" && value.trim().length >= 3 ? value.trim().slice(0, 500) : null);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class SupplierBillSteps {
  constructor(
    private readonly pool: Pool,
    private readonly ledger: SupplierAccountService,
    private readonly settings: { get<T>(tenantId: string, key: string, fallback: T): Promise<T>; set<T>(tenantId: string, key: string, value: T): Promise<T> },
  ) {}

  async list(tenantId: string): Promise<{ drafts: BillDraft[]; limitMinor: number | null }> {
    const drafts = await withOrg(this.pool, tenantId, async (c) => (await c.query(
      `${SELECT} where d.organization_id = $1 order by (d.status in ('submitted', 'reviewed')) desc, d.submitted_at desc limit 200`, [tenantId])).rows.map(toDraft));
    return { drafts, limitMinor: await this.limit(tenantId) };
  }

  limit(tenantId: string): Promise<number | null> {
    return this.settings.get<number | null>(tenantId, APPROVAL_LIMIT, null);
  }

  async setLimit(tenantId: string, value: unknown): Promise<number | null> {
    if (value !== null && (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)) {
      throw new SupplierAccountError("The limit must be an amount above 0, or empty: then the owner approves every bill.", 422, "supplier-limit");
    }
    return this.settings.set(tenantId, APPROVAL_LIMIT, value as number | null);
  }

  /** Enters a bill and sends it for review. A repeat with the same key changes nothing. */
  async submit(tenantId: string, supplierId: string, input: BillInput, userId: string | null, requestKey: string | null): Promise<{ draft: BillDraft; replayed: boolean }> {
    const read = this.ledger.readBill(input);
    if (!UUID.test(supplierId)) throw new SupplierAccountError("Supplier not found.", 404, "supplier-missing");
    const saved = await withOrg(this.pool, tenantId, async (c) => {
      await c.query("select pg_advisory_xact_lock(hashtextextended('supplier-bill-drafts:' || $1, 0))", [tenantId]);
      const body = JSON.stringify(input);
      if (requestKey) {
        const before = (await c.query<{ id: string; same: boolean }>(
          "select id, supplier_id = $3 and body = $4::jsonb as same from supplier_bill_drafts where organization_id = $1 and request_key = $2", [tenantId, requestKey, supplierId, body])).rows[0];
        if (before && !before.same) throw new SupplierAccountError("This request key was used for something else.", 409, "request-key-reused");
        if (before) return { id: before.id, replayed: true };
      }
      if (!(await c.query("select 1 from suppliers where organization_id = $1 and id = $2", [tenantId, supplierId])).rowCount) {
        throw new SupplierAccountError("Supplier not found.", 404, "supplier-missing");
      }
      const taken = await c.query(
        "select 1 from supplier_bill_drafts where organization_id = $1 and supplier_id = $2 and lower(document_number) = lower($3) and status in ('submitted', 'reviewed')", [tenantId, supplierId, read.number]);
      if (taken.rowCount) throw new SupplierAccountError("This bill is already waiting for approval.", 409, "supplier-bill-waiting");
      const r = await c.query<{ id: string }>(
        `insert into supplier_bill_drafts (organization_id, supplier_id, document_number, total_minor, body, submitted_by, request_key)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`, [tenantId, supplierId, read.number, read.total, body, userId, requestKey]);
      return { id: r.rows[0]!.id, replayed: false };
    });
    return { draft: await this.get(tenantId, saved.id), replayed: saved.replayed };
  }

  /** Finance checked the paper against the goods. */
  async review(tenantId: string, id: string, by: BillActor, override: unknown): Promise<BillDraft> {
    await withOrg(this.pool, tenantId, async (c) => {
      const d = await this.waiting(c, tenantId, id, ["submitted"]);
      const reason = this.exception(d.submitted_by === by.userId, by, override, "Another person has to review a bill you entered.");
      await c.query("update supplier_bill_drafts set status = 'reviewed', reviewed_by = $2, reviewed_at = now(), override_reason = coalesce($3, override_reason) where id = $1", [id, by.userId, reason]);
    });
    return this.get(tenantId, id);
  }

  /** Writes the bill on the supplier's account, together with who approved it. */
  async approve(tenantId: string, id: string, by: BillActor, override: unknown): Promise<{ draft: BillDraft; replayed: boolean }> {
    const draft = await this.get(tenantId, id);
    const limit = await this.limit(tenantId);
    const { replayed } = await this.ledger.bill(tenantId, draft.supplierId, draft.body, by.userId, `bill-draft:${id}`, async (c, entryId) => {
      const d = await this.waiting(c, tenantId, id, ["reviewed"]);
      if (limit === null && !by.override) throw new SupplierAccountError("No approval limit is set, so the owner has to approve this bill.", 403, "supplier-no-limit");
      // Paying first and approving afterwards is the same as paying the bill you approved.
      const paid = (await c.query(
        `select 1 from supplier_entries e where e.organization_id = $1 and e.supplier_id = $2 and e.kind = 'payment' and e.created_by = $3 and e.reverses_id is null
            and not exists (select 1 from supplier_entries r where r.reverses_id = e.id)
            and -e.amount_minor > coalesce((select sum(a.amount_minor) from supplier_allocations a where a.credit_id = e.id), 0) limit 1`,
        [tenantId, draft.supplierId, by.userId])).rowCount === 1;
      const over = limit !== null && Number(d.total_minor) > limit;
      const reason = this.exception(over || paid || d.submitted_by === by.userId || d.reviewed_by === by.userId, by, override,
        over ? "This bill is above the approval limit; the owner has to approve it."
          : paid ? "You paid this supplier money that covers no bill yet, so another person has to approve." : "Another person has to approve a bill you entered or reviewed.",
        over ? "supplier-over-limit" : undefined);
      await c.query(
        `update supplier_bill_drafts set status = 'approved', decided_by = $2, decided_at = now(), entry_id = $3,
                override_reason = coalesce($4, override_reason) where id = $1`, [id, by.userId, entryId, reason]);
    });
    return { draft: await this.get(tenantId, id), replayed };
  }

  /** Sends it back with a reason. A corrected bill is entered as a new one. */
  async giveBack(tenantId: string, id: string, by: BillActor, reason: unknown): Promise<BillDraft> {
    const why = words(reason);
    if (!why) throw new SupplierAccountError("Write the reason (at least 3 characters).", 422, "supplier-reason");
    await withOrg(this.pool, tenantId, async (c) => {
      await this.waiting(c, tenantId, id, ["submitted", "reviewed"]);
      await c.query("update supplier_bill_drafts set status = 'returned', decided_by = $2, decided_at = now(), decision_reason = $3 where id = $1", [id, by.userId, why]);
    });
    return this.get(tenantId, id);
  }

  /** The check before a payment: not by the person who approved the bill, nor past it by naming no bill. */
  payer(tenantId: string, by: BillActor, override: unknown): MayPay {
    return async (c, supplierId, billId, creditId) => {
      // Matching someone's payment to the bill they approved needs the owner too.
      if (creditId && UUID.test(creditId) && billId && UUID.test(billId)) {
        const same = await c.query(
          `select 1 from supplier_bill_drafts d join supplier_entries p on p.organization_id = d.organization_id and p.id = $3 and p.kind = 'payment'
            where d.organization_id = $1 and d.entry_id = $2 and d.decided_by = p.created_by`, [tenantId, billId, creditId]);
        this.exception((same.rowCount ?? 0) > 0, by, override, "The person who paid this also approved the bill.");
      }
      const own = billId === null
        ? await c.query(
            `select 1 from supplier_bill_drafts d join supplier_entries e on e.id = d.entry_id
              where d.organization_id = $1 and d.supplier_id = $2 and d.decided_by = $3
                and not exists (select 1 from supplier_entries r where r.reverses_id = e.id)
                and e.amount_minor > coalesce((select sum(a.amount_minor) from supplier_allocations a where a.debit_id = e.id), 0) limit 1`, [tenantId, supplierId, by.userId])
        : UUID.test(billId)
          ? await c.query("select 1 from supplier_bill_drafts where organization_id = $1 and entry_id = $2 and decided_by = $3", [tenantId, billId, by.userId])
          : { rowCount: 0 };
      this.exception((own.rowCount ?? 0) > 0, by, override, billId === null
        ? "You approved an unpaid bill of this supplier, so another person has to pay."
        : "You approved this bill, so another person has to pay it.");
    };
  }

  private exception(needed: boolean, by: BillActor, override: unknown, message: string, code = "supplier-same-person"): string | null {
    if (!needed) return null;
    if (!by.override) throw new SupplierAccountError(message, 403, code);
    const reason = words(override);
    if (!reason) throw new SupplierAccountError(`${message} As the owner, write why you do it yourself.`, 409, "supplier-override-reason");
    return reason;
  }

  private async waiting(c: PoolClient, tenantId: string, id: string, states: string[]) {
    const d = UUID.test(id) ? (await c.query<{ status: string; submitted_by: string | null; reviewed_by: string | null; total_minor: string }>(
      "select status, submitted_by, reviewed_by, total_minor from supplier_bill_drafts where organization_id = $1 and id = $2 for update", [tenantId, id])).rows[0] : undefined;
    if (!d) throw new SupplierAccountError("Bill not found.", 404, "supplier-entry-missing");
    if (!states.includes(d.status)) throw new SupplierAccountError("This bill is not at that step any more.", 409, "supplier-bill-step");
    return d;
  }

  async get(tenantId: string, id: string): Promise<BillDraft> {
    const row = UUID.test(id) ? await withOrg(this.pool, tenantId, async (c) =>
      (await c.query(`${SELECT} where d.organization_id = $1 and d.id = $2`, [tenantId, id])).rows[0]) : undefined;
    if (!row) throw new SupplierAccountError("Bill not found.", 404, "supplier-entry-missing");
    return toDraft(row);
  }
}
