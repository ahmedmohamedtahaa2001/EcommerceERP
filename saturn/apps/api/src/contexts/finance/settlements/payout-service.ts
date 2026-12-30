import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { takeBackPayoutCash } from "../cash/service";
import { businessCurrencyOf, NotBusinessCurrencyError } from "../../platform/company/business-currency";

/**
 * Courier payouts: the money that really reached the business. It is written
 * by hand from the bank or the cash receipt, and never derived from a
 * statement. A payout is never edited; a mistake is reversed. Linking one to a
 * statement says what it paid; the difference is shown and never spread over
 * orders. No payment, order or profit figure changes here.
 * Design: madar-rea/modules/collections/saturn-design.md
 */
export const PAYOUT_CARRIERS = ["bosta", "posta", "jt", "other"] as const;
const MAX_MINOR = 1_000_000_000_00;

export class PayoutError extends Error {
  constructor(
    message: string,
    readonly statusCode: 404 | 409 | 422,
    readonly code: string,
    readonly problemParams?: Record<string, string>,
  ) {
    super(message);
    this.name = "PayoutError";
  }
}

export type PayoutState = "open" | "matched" | "explained" | "reversed" | "reversal";

export interface Payout {
  id: string;
  carrier: string;
  receivedOn: string;
  amountMinor: number;
  currency: string;
  reference: string | null;
  note: string | null;
  state: PayoutState;
  /** How much of it is tied to statements. */
  linkedMinor: number;
  statements: { fileId: string; amountMinor: number }[];
  reversesId: string | null;
  reverseReason: string | null;
  explanation: string | null;
  explainedBy: string | null;
  createdBy: string | null;
  createdAt: Date;
}

/** An imported statement in one currency, and how much of it has been paid. */
export interface PayoutStatement {
  fileId: string;
  carrier: string;
  currency: string;
  importedAt: Date;
  lines: number;
  /** Reported cash less reported fees: what the courier should pay. */
  expectedMinor: number;
  receivedMinor: number;
  differenceMinor: number;
}

export interface PayoutOverview {
  payouts: Payout[];
  statements: PayoutStatement[];
  totals: {
    carrier: string;
    currency: string;
    receivedMinor: number;
    payouts: number;
    /** Null: no statement of this courier is imported, so nothing says what to expect. */
    expectedMinor: number | null;
    differenceMinor: number | null;
  }[];
}

export interface PayoutInput {
  carrier: string;
  receivedOn: string;
  amountMinor: number;
  currency?: string | undefined;
  reference?: string | undefined;
  note?: string | undefined;
  /** The person saw that an equal payout exists and says this is another one. */
  confirmSame?: boolean | undefined;
}

export function payoutState(p: { reversesId: string | null; reversed: boolean; amountMinor: number; linkedMinor: number; explained: boolean }): PayoutState {
  if (p.reversesId !== null) return "reversal";
  if (p.reversed) return "reversed";
  if (p.linkedMinor === p.amountMinor) return "matched";
  return p.explained ? "explained" : "open";
}

const SELECT = `
  select p.*, to_char(p.received_on, 'YYYY-MM-DD') as received_day,
         app_member_name(p.organization_id, p.created_by) as created_name,
         app_member_name(p.organization_id, p.explained_by) as explained_name,
         exists (select 1 from courier_payouts r where r.reverses_id = p.id) as reversed,
         coalesce((select json_agg(json_build_object('fileId', l.file_id, 'amountMinor', l.amount_minor) order by l.linked_at)
                     from courier_payout_statements l where l.payout_id = p.id), '[]'::json) as links
    from courier_payouts p`;

function toPayout(r: Record<string, unknown>): Payout {
  const statements = r.links as Payout["statements"];
  const linkedMinor = statements.reduce((s, l) => s + Number(l.amountMinor), 0);
  const amountMinor = Number(r.amount_minor);
  const reversesId = (r.reverses_id as string | null) ?? null;
  return {
    id: String(r.id),
    carrier: String(r.carrier),
    receivedOn: String(r.received_day),
    amountMinor,
    currency: String(r.currency),
    reference: (r.reference as string | null) ?? null,
    note: (r.note as string | null) ?? null,
    state: payoutState({ reversesId, reversed: r.reversed as boolean, amountMinor, linkedMinor, explained: r.explanation !== null }),
    linkedMinor,
    statements,
    reversesId,
    reverseReason: (r.reverse_reason as string | null) ?? null,
    explanation: (r.explanation as string | null) ?? null,
    explainedBy: (r.explained_name as string | null) ?? null,
    createdBy: (r.created_name as string | null) ?? null,
    createdAt: r.created_at as Date,
  };
}

const text = (value: string | undefined, max: number): string | null => {
  const v = (value ?? "").trim();
  if (v.length > max) throw new PayoutError(`Keep it under ${max} characters.`, 422, "payout-text-long", { max: String(max) });
  return v === "" ? null : v;
};
const reasonOf = (value: string): string => {
  const v = text(value, 500);
  if (v === null || v.length < 3) throw new PayoutError("Write the reason (at least 3 characters).", 422, "payout-reason");
  return v;
};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export class PayoutService {
  constructor(private readonly pool: Pool, private readonly clock: { now(): Date } = { now: () => new Date() }) {}

  async overview(tenantId: string): Promise<PayoutOverview> {
    return withOrg(this.pool, tenantId, async (c) => {
      const payouts = (await c.query(
        `${SELECT} where p.organization_id = $1 order by p.received_on desc, p.created_at desc limit 500`, [tenantId])).rows.map(toPayout);
      const statements = await this.statements(c, tenantId);
      const received = (await c.query<{ carrier: string; currency: string; amount: string; n: number }>(
        `select p.carrier, p.currency, sum(p.amount_minor)::text as amount,
                (count(*) filter (where p.reverses_id is null
                   and not exists (select 1 from courier_payouts r where r.reverses_id = p.id)))::int as n
           from courier_payouts p where p.organization_id = $1 group by 1, 2`, [tenantId])).rows;
      const keys = [...new Set([...received, ...statements].map((x) => `${x.carrier}|${x.currency}`))].sort();
      return {
        payouts,
        statements,
        totals: keys.map((key) => {
          const [carrier, currency] = key.split("|") as [string, string];
          const got = received.find((r) => r.carrier === carrier && r.currency === currency);
          const due = statements.filter((s) => s.carrier === carrier && s.currency === currency);
          const receivedMinor = Number(got?.amount ?? 0);
          const expectedMinor = due.length > 0 ? due.reduce((s, d) => s + d.expectedMinor, 0) : null;
          return {
            carrier, currency, receivedMinor, payouts: got?.n ?? 0, expectedMinor,
            differenceMinor: expectedMinor === null ? null : receivedMinor - expectedMinor,
          };
        }),
      };
    });
  }

  async create(tenantId: string, input: PayoutInput, userId: string | null, requestKey: string | null): Promise<{ payout: Payout; replayed: boolean }> {
    if (!(PAYOUT_CARRIERS as readonly string[]).includes(input.carrier)) {
      throw new PayoutError("Choose the courier.", 422, "payout-carrier");
    }
    if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0 || input.amountMinor > MAX_MINOR) {
      throw new PayoutError("Enter the amount received, more than 0.", 422, "payout-amount");
    }
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(this.clock.now());
    const day = input.receivedOn;
    const real = /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)) && new Date(`${day}T00:00:00Z`).toISOString().startsWith(day);
    if (!real || day > today || day < "2015-01-01") {
      throw new PayoutError("Enter the day the money arrived; it can't be in the future.", 422, "payout-date");
    }
    const reference = text(input.reference, 120);
    const note = text(input.note, 500);
    return this.write(tenantId, async (c) => {
      const currency = await businessCurrencyOf(c, tenantId);
      const asked = input.currency?.trim().toUpperCase();
      if (asked && asked !== currency) throw new NotBusinessCurrencyError(asked, currency, "Courier payouts");
      const body = { carrier: input.carrier, receivedOn: day, amountMinor: input.amountMinor, currency, reference, note };
      const earlier = await this.byKey(c, tenantId, requestKey, body);
      if (earlier) return { payout: earlier, replayed: true };
      if (!input.confirmSame) {
        const same = await c.query(
          `select 1 from courier_payouts p
            where p.organization_id = $1 and p.carrier = $2 and p.received_on = $3::date and p.amount_minor = $4
              and p.currency = $5 and p.reference is not distinct from $6
              and not exists (select 1 from courier_payouts r where r.reverses_id = p.id) limit 1`,
          [tenantId, input.carrier, day, input.amountMinor, currency, reference]);
        if (same.rows.length > 0) {
          throw new PayoutError("A payout with the same courier, day, amount and reference is already entered.", 409, "payout-looks-same");
        }
      }
      const { rows } = await c.query<{ id: string }>(
        `insert into courier_payouts (organization_id, carrier, received_on, amount_minor, currency, reference, note, request_key, request_body, created_by)
         values ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10) returning id`,
        [tenantId, input.carrier, day, input.amountMinor, currency, reference, note, requestKey, requestKey ? JSON.stringify(body) : null, userId]);
      return { payout: await this.one(c, tenantId, rows[0]!.id), replayed: false };
    });
  }

  /** Takes a wrong payout back with an equal, opposite row; the first one stays readable. */
  async reverse(tenantId: string, id: string, reason: string, userId: string | null): Promise<{ before: Payout; payout: Payout; replayed: boolean }> {
    const why = reasonOf(reason);
    return this.write(tenantId, async (c) => {
      const payout = await this.one(c, tenantId, id);
      if (payout.state === "reversal") throw new PayoutError("This row already takes a payout back.", 409, "payout-is-reversal");
      if (payout.state === "reversed") return { before: payout, payout, replayed: true };
      await c.query("delete from courier_payout_statements where organization_id = $1 and payout_id = $2", [tenantId, id]);
      await c.query(
        `insert into courier_payouts (organization_id, carrier, received_on, amount_minor, currency, reference, reverses_id, reverse_reason, created_by)
         select organization_id, carrier, received_on, -amount_minor, currency, reference, id, $3, $4
           from courier_payouts where organization_id = $1 and id = $2`, [tenantId, id, why, userId]);
      await takeBackPayoutCash(c, tenantId, id, why, userId);
      return { before: payout, payout: await this.one(c, tenantId, id), replayed: false };
    });
  }

  /** Says which statement a payout paid, and how much of it. */
  async link(tenantId: string, id: string, fileId: string, amountMinor: number, userId: string | null): Promise<Payout> {
    if (!Number.isInteger(amountMinor) || amountMinor <= 0) throw new PayoutError("Enter an amount more than 0.", 422, "payout-amount");
    return this.write(tenantId, async (c) => {
      const payout = this.active(await this.one(c, tenantId, id));
      if (payout.statements.some((s) => s.fileId === fileId)) {
        throw new PayoutError("This statement is already linked to the payout.", 409, "payout-already-linked");
      }
      const statement = UUID.test(fileId)
        ? (await this.statements(c, tenantId, fileId)).find((s) => s.currency === payout.currency)
        : undefined;
      if (!statement) throw new PayoutError("No statement with money in this currency.", 404, "payout-statement-missing");
      if (statement.carrier !== payout.carrier) throw new PayoutError("The statement is from another courier.", 409, "payout-other-courier");
      const free = Math.min(payout.amountMinor - payout.linkedMinor, statement.expectedMinor - statement.receivedMinor);
      if (amountMinor > free) {
        throw new PayoutError("More than is left of the payout or the statement.", 409, "payout-link-too-much", {
          left: (Math.max(free, 0) / 100).toFixed(2), currency: payout.currency,
        });
      }
      await c.query(
        "insert into courier_payout_statements (organization_id, payout_id, file_id, amount_minor, linked_by) values ($1, $2, $3, $4, $5)",
        [tenantId, id, fileId, amountMinor, userId]);
      return this.one(c, tenantId, id);
    });
  }

  async unlink(tenantId: string, id: string, fileId: string): Promise<{ payout: Payout; removedMinor: number }> {
    return this.write(tenantId, async (c) => {
      const payout = await this.one(c, tenantId, id);
      const link = payout.statements.find((s) => s.fileId === fileId);
      if (!link) throw new PayoutError("This statement isn't linked to the payout.", 404, "payout-statement-missing");
      await c.query("delete from courier_payout_statements where organization_id = $1 and payout_id = $2 and file_id = $3", [tenantId, id, fileId]);
      return { payout: await this.one(c, tenantId, id), removedMinor: link.amountMinor };
    });
  }

  /** A person accepts what no statement explains, and says why. */
  async explain(tenantId: string, id: string, reason: string, userId: string | null): Promise<{ before: string | null; payout: Payout }> {
    const why = reasonOf(reason);
    return this.write(tenantId, async (c) => {
      const payout = this.active(await this.one(c, tenantId, id));
      if (payout.state === "matched") throw new PayoutError("The statements already cover this payout.", 409, "payout-matched");
      await c.query(
        "update courier_payouts set explanation = $3, explained_by = $4, explained_at = now() where organization_id = $1 and id = $2",
        [tenantId, id, why, userId]);
      return { before: payout.explanation, payout: await this.one(c, tenantId, id) };
    });
  }

  /** One change at a time per business: checks and the write see the same rows. */
  private write<T>(tenantId: string, work: (c: PoolClient) => Promise<T>): Promise<T> {
    return withOrg(this.pool, tenantId, async (c) => {
      await c.query("select pg_advisory_xact_lock(hashtextextended('courier-payouts:' || $1, 0))", [tenantId]);
      return work(c);
    });
  }

  private active(payout: Payout): Payout {
    if (payout.state === "reversed" || payout.state === "reversal") {
      throw new PayoutError("This payout was taken back.", 409, "payout-reversed");
    }
    return payout;
  }

  private async one(c: PoolClient, tenantId: string, id: string): Promise<Payout> {
    const row = UUID.test(id) ? (await c.query(`${SELECT} where p.organization_id = $1 and p.id = $2`, [tenantId, id])).rows[0] : undefined;
    if (!row) throw new PayoutError("Payout not found.", 404, "payout-not-found");
    return toPayout(row as Record<string, unknown>);
  }

  private async byKey(c: PoolClient, tenantId: string, key: string | null, body: unknown): Promise<Payout | null> {
    if (key === null) return null;
    const { rows } = await c.query<{ id: string; same: boolean }>(
      "select id, request_body = $3::jsonb as same from courier_payouts where organization_id = $1 and request_key = $2",
      [tenantId, key, JSON.stringify(body)]);
    if (!rows[0]) return null;
    if (!rows[0].same) throw new PayoutError("This request key was used for another payout.", 409, "request-key-reused");
    return this.one(c, tenantId, rows[0].id);
  }

  private async statements(c: PoolClient, tenantId: string, fileId: string | null = null): Promise<PayoutStatement[]> {
    const { rows } = await c.query<{ id: string; carrier: string; currency: string; imported_at: Date; lines: number; expected: string; received: string }>(
      `select f.id, f.carrier, l.currency, f.imported_at, l.lines, l.expected::text,
              coalesce((select sum(s.amount_minor) from courier_payout_statements s
                          join courier_payouts p on p.id = s.payout_id
                         where s.file_id = f.id and p.currency = l.currency), 0)::text as received
         from settlement_files f
         join lateral (select sl.currency, count(*)::int as lines,
                              sum(sl.amount_minor::bigint - coalesce(sl.deduction_minor, 0)) as expected
                         from settlement_lines sl
                        where sl.organization_id = f.organization_id and sl.file_id = f.id group by sl.currency) l on true
        where f.organization_id = $1 and ($2::uuid is null or f.id = $2)
        order by f.imported_at desc`, [tenantId, fileId]);
    return rows.map((r) => ({
      fileId: r.id, carrier: r.carrier, currency: r.currency, importedAt: r.imported_at, lines: r.lines,
      expectedMinor: Number(r.expected), receivedMinor: Number(r.received), differenceMinor: Number(r.received) - Number(r.expected),
    }));
  }
}
