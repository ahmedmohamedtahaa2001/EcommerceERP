import { maskPhone, maskPhonesInText } from "@saturn/shared";
import { currentPhoneAccess } from "../../../infrastructure/supabase/request-context";
import type { Pool, PoolClient } from "pg";
import { businessCurrencyOf } from "../../platform/company/business-currency";
import * as XLSX from "xlsx";

import type { ApprovalService } from "../../automation/approvals/service";
import type { OrderService } from "../orders/service";
import { withOrg } from "../../../infrastructure/supabase/with-org";

/**
 * Quotations for wholesale / B2B customers (Botopia comparison): a quote is
 * built from the catalogue, checked, sent (as Excel), and either accepted —
 * which turns it into a normal order — or lost / expired. A discount above
 * the business's limit goes through an approval first.
 */

export type QuoteStatus = "draft" | "pending_approval" | "approved" | "sent" | "accepted" | "lost" | "expired";

export interface QuoteLine {
  id: string;
  variantId: string;
  sku: string;
  description: string | null;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
}

export interface Quote {
  id: string;
  quoteNumber: string;
  customerId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  leadId: string | null;
  status: QuoteStatus;
  currency: string;
  subtotalMinor: number;
  discountMinor: number;
  totalMinor: number;
  validUntil: string | null;
  notes: string | null;
  lostReason: string | null;
  orderId: string | null;
  approvalId: string | null;
  sentAt: Date | null;
  createdAt: Date;
  lines: QuoteLine[];
}

export class QuoteError extends Error {
  readonly statusCode: number;
  readonly code = "quote-invalid";
  constructor(message: string, statusCode = 422) {
    super(message);
    this.name = "QuoteError";
    this.statusCode = statusCode;
  }
}

interface LineInput {
  sku?: unknown;
  quantity?: unknown;
  unitPriceMinor?: unknown;
  description?: unknown;
}

const DEFAULT_VALID_DAYS = 14;
/** Discount (% of subtotal) above which a quote needs approval before it is sent. */
export const QUOTE_DISCOUNT_LIMIT_KEY = "quotes.discount_approval_percent";
const DEFAULT_DISCOUNT_LIMIT = 10;
const EDITABLE: QuoteStatus[] = ["draft", "approved"];

export class QuoteService {
  constructor(
    private readonly deps: {
      pool: Pool;
      approvals: ApprovalService;
      orders: Pick<OrderService, "createOrder">;
      settings?: { get<T>(tenantId: string, key: string, fallback: T): Promise<T> };
    },
  ) {
    deps.approvals.onDecided("quote.discount", async (tenantId, request, client) => {
      if (!request.subjectId) return;
      await client.query(
        `update quotes set status = $3, updated_at = now()
          where organization_id = $1 and id = $2 and status = 'pending_approval'`,
        [tenantId, request.subjectId, request.status === "approved" ? "approved" : "draft"],
      );
    });
  }

  async list(tenantId: string, status?: unknown): Promise<Omit<Quote, "lines">[]> {
    await this.expireOld(tenantId);
    const filter = typeof status === "string" && status !== "" ? status : null;
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `${QUOTE_SELECT} where q.organization_id = $1 and ($2::text is null or q.status = $2)
          order by q.created_at desc limit 300`,
        [tenantId, filter],
      );
      return rows.map(toQuote);
    });
  }

  async get(tenantId: string, id: string): Promise<Quote> {
    return withOrg(this.deps.pool, tenantId, (c) => this.load(c, tenantId, id));
  }

  async create(
    tenantId: string,
    actorId: string | null,
    input: { customerId?: unknown; leadId?: unknown; lines?: unknown; discountMinor?: unknown; validUntil?: unknown; notes?: unknown },
  ): Promise<Quote> {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const number = await this.nextNumber(c, tenantId);
      const { rows } = await c.query<{ id: string }>(
        `insert into quotes (organization_id, quote_number, customer_id, lead_id, valid_until, notes, created_by, currency)
         values ($1, $2, $3, $4, $5, $6, $7, (select default_currency from organizations where id = $1)) returning id`,
        [
          tenantId,
          number,
          uuidOrNull(input.customerId),
          uuidOrNull(input.leadId),
          dateOr(input.validUntil, addDays(new Date(), DEFAULT_VALID_DAYS)),
          textOrNull(input.notes, 2000),
          actorId,
        ],
      );
      const id = rows[0]!.id;
      await this.writeLines(c, tenantId, id, input.lines, input.discountMinor);
      if (input.leadId) {
        await c.query(
          `update leads set stage = 'quote', updated_at = now()
            where organization_id = $1 and id = $2 and stage in ('qualified','follow_up','in_contact')`,
          [tenantId, uuidOrNull(input.leadId)],
        );
      }
      return this.load(c, tenantId, id);
    });
  }

  /** Changes a draft (or an approved quote, which then needs approval again if still over the limit). */
  async update(
    tenantId: string,
    id: string,
    input: { customerId?: unknown; lines?: unknown; discountMinor?: unknown; validUntil?: unknown; notes?: unknown },
  ): Promise<Quote> {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const quote = await this.load(c, tenantId, id);
      if (!EDITABLE.includes(quote.status)) {
        throw new QuoteError(`A ${quote.status} quote can't be changed; duplicate it instead.`, 409);
      }
      await c.query(
        `update quotes set customer_id = coalesce($3, customer_id), valid_until = coalesce($4, valid_until),
                notes = case when $5::boolean then $6 else notes end, status = 'draft', updated_at = now()
          where organization_id = $1 and id = $2`,
        [
          tenantId,
          id,
          uuidOrNull(input.customerId),
          input.validUntil === undefined ? null : dateOr(input.validUntil, quote.validUntil ?? addDays(new Date(), DEFAULT_VALID_DAYS)),
          input.notes !== undefined,
          textOrNull(input.notes, 2000),
        ],
      );
      if (input.lines !== undefined || input.discountMinor !== undefined) {
        await this.writeLines(
          c,
          tenantId,
          id,
          input.lines ?? quote.lines.map((l) => ({ sku: l.sku, quantity: l.quantity, unitPriceMinor: l.unitPriceMinor, description: l.description })),
          input.discountMinor ?? quote.discountMinor,
        );
      }
      return this.load(c, tenantId, id);
    });
  }

  /**
   * Sends the quote. Over the discount limit it first goes to approval
   * (status pending_approval); once approved, sending again marks it sent.
   */
  async send(tenantId: string, id: string, actorId: string | null): Promise<Quote> {
    const limit = this.deps.settings
      ? await this.deps.settings.get<number>(tenantId, QUOTE_DISCOUNT_LIMIT_KEY, DEFAULT_DISCOUNT_LIMIT)
      : DEFAULT_DISCOUNT_LIMIT;
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const quote = await this.load(c, tenantId, id);
      if (quote.status === "sent") return quote;
      if (!["draft", "approved"].includes(quote.status)) {
        throw new QuoteError(`A ${quote.status} quote can't be sent.`, 409);
      }
      if (!quote.customerId) throw new QuoteError("Choose the customer before sending the quote.");
      if (quote.lines.length === 0) throw new QuoteError("Add at least one item.");
      const percent = quote.subtotalMinor > 0 ? (quote.discountMinor / quote.subtotalMinor) * 100 : 0;
      if (quote.status === "draft" && percent > limit) {
        const approvalId = await this.deps.approvals.raise(c, tenantId, {
          kind: "quote.discount",
          subjectType: "quote",
          subjectId: id,
          summary: `Quote ${quote.quoteNumber}: ${percent.toFixed(1)}% discount (limit ${limit}%)`,
          payload: { quoteNumber: quote.quoteNumber, discountPercent: Math.round(percent * 10) / 10, limitPercent: limit },
          amountMinor: quote.discountMinor,
          requestedBy: actorId,
        });
        await c.query(
          `update quotes set status = 'pending_approval', approval_id = $3, updated_at = now()
            where organization_id = $1 and id = $2`,
          [tenantId, id, approvalId],
        );
        return this.load(c, tenantId, id);
      }
      await c.query(
        `update quotes set status = 'sent', sent_at = now(), updated_at = now() where organization_id = $1 and id = $2`,
        [tenantId, id],
      );
      return this.load(c, tenantId, id);
    });
  }

  /** The customer said yes: the quote becomes an order (discount spread over the lines). */
  async accept(
    tenantId: string,
    id: string,
    input: { address?: unknown; payment?: unknown },
  ): Promise<Quote> {
    const quote = await this.get(tenantId, id);
    if (quote.status === "accepted") return quote;
    if (quote.status !== "sent") throw new QuoteError("Only a sent quote can be accepted.", 409);
    if (quote.validUntil && quote.validUntil < new Date().toISOString().slice(0, 10)) {
      throw new QuoteError("This quote has expired; update it and send it again.", 409);
    }
    if (!quote.customerPhone) throw new QuoteError("The customer has no phone number.");
    const address = (input.address ?? {}) as Record<string, unknown>;
    if (typeof address.line1 !== "string" || typeof address.governorate !== "string") {
      throw new QuoteError("The delivery address (line1 and governorate) is required.");
    }
    const method = input.payment === "prepaid" ? "prepaid" : "cod";
    const factor = quote.subtotalMinor > 0 ? 1 - quote.discountMinor / quote.subtotalMinor : 1;
    const created = await this.deps.orders.createOrder(tenantId, `quote-${quote.id}`, {
      customer: { phone: quote.customerPhone, ...(quote.customerName ? { fullName: quote.customerName } : {}) },
      address: {
        line1: address.line1,
        governorate: address.governorate,
        ...(typeof address.city === "string" ? { city: address.city } : {}),
        ...(typeof address.line2 === "string" ? { line2: address.line2 } : {}),
      },
      lines: quote.lines.map((l) => ({
        sku: l.sku,
        quantity: l.quantity,
        unitPriceMinor: Math.round(l.unitPriceMinor * factor),
        currency: quote.currency,
      })),
      payment: { method },
      channel: "quote",
      externalOrderId: quote.quoteNumber,
      // The quote's negotiated prices (in the business currency) are kept.
    }, { pricing: "source" });
    const orderId = created.result.order.id;
    return withOrg(this.deps.pool, tenantId, async (c) => {
      await c.query(
        `update quotes set status = 'accepted', order_id = $3, decided_at = now(), updated_at = now()
          where organization_id = $1 and id = $2`,
        [tenantId, id, orderId],
      );
      if (quote.leadId) {
        await c.query(
          `update leads set stage = 'order_created', order_id = $3, updated_at = now()
            where organization_id = $1 and id = $2 and stage = 'quote'`,
          [tenantId, quote.leadId, orderId],
        );
      }
      return this.load(c, tenantId, id);
    });
  }

  async markLost(tenantId: string, id: string, reason: unknown): Promise<Quote> {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const quote = await this.load(c, tenantId, id);
      if (["accepted", "lost"].includes(quote.status)) throw new QuoteError(`This quote is already ${quote.status}.`, 409);
      await c.query(
        `update quotes set status = 'lost', lost_reason = $3, decided_at = now(), updated_at = now()
          where organization_id = $1 and id = $2`,
        [tenantId, id, textOrNull(reason, 300)],
      );
      return this.load(c, tenantId, id);
    });
  }

  /** The quote as an Excel offer, in the customer's language. */
  async toExcel(tenantId: string, id: string, lang: "ar" | "en"): Promise<{ quote: Quote; file: Buffer }> {
    const quote = await this.get(tenantId, id);
    const L = lang === "ar"
      ? { title: "عرض سعر", number: "رقم العرض", customer: "العميل", valid: "صالح حتى", sku: "الكود", item: "الصنف", qty: "الكمية", price: "سعر الوحدة", total: "الإجمالي", subtotal: "المجموع", discount: "الخصم", grand: "الإجمالي بعد الخصم", notes: "ملاحظات" }
      : { title: "Quotation", number: "Quote #", customer: "Customer", valid: "Valid until", sku: "SKU", item: "Item", qty: "Qty", price: "Unit price", total: "Total", subtotal: "Subtotal", discount: "Discount", grand: "Total after discount", notes: "Notes" };
    const pounds = (m: number) => Math.round(m) / 100;
    const rows: (string | number)[][] = [
      [L.title],
      [L.number, quote.quoteNumber],
      // A name in a file is for who may contact the customer.
      [L.customer, currentPhoneAccess() === "full" ? (quote.customerName ?? quote.customerPhone ?? "") : maskPhone(quote.customerPhone ?? "", currentPhoneAccess())],
      [L.valid, quote.validUntil ?? ""],
      [],
      [L.sku, L.item, L.qty, `${L.price} (${quote.currency})`, `${L.total} (${quote.currency})`],
      ...quote.lines.map((l) => [l.sku, l.description ?? "", l.quantity, pounds(l.unitPriceMinor), pounds(l.lineTotalMinor)]),
      [],
      ["", "", "", L.subtotal, pounds(quote.subtotalMinor)],
      ["", "", "", L.discount, pounds(quote.discountMinor)],
      ["", "", "", L.grand, pounds(quote.totalMinor)],
    ];
    if (quote.notes) rows.push([], [L.notes, maskPhonesInText(quote.notes, currentPhoneAccess())]);
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    sheet["!cols"] = [{ wch: 18 }, { wch: 36 }, { wch: 8 }, { wch: 16 }, { wch: 18 }];
    const book = XLSX.utils.book_new();
    if (lang === "ar") book.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(book, sheet, quote.quoteNumber.slice(0, 31));
    return { quote, file: XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer };
  }

  // ---------------------------------------------------------------------------

  private async expireOld(tenantId: string): Promise<void> {
    await withOrg(this.deps.pool, tenantId, (c) =>
      c.query(
        `update quotes set status = 'expired', updated_at = now()
          where organization_id = $1 and status = 'sent' and valid_until < current_date`,
        [tenantId],
      ),
    );
  }

  private async nextNumber(c: PoolClient, tenantId: string): Promise<string> {
    const year = new Date().getUTCFullYear();
    await c.query("select pg_advisory_xact_lock(hashtext($1))", [`quote-number:${tenantId}`]);
    const { rows } = await c.query<{ n: number }>(
      `select coalesce(max(substring(quote_number from '[0-9]+$')::int), 0) + 1 as n
         from quotes where organization_id = $1 and quote_number like $2`,
      [tenantId, `Q-${year}-%`],
    );
    return `Q-${year}-${String(rows[0]!.n).padStart(4, "0")}`;
  }

  private async writeLines(c: PoolClient, tenantId: string, quoteId: string, raw: unknown, discount: unknown) {
    if (raw !== undefined && !Array.isArray(raw)) throw new QuoteError("lines must be a list.");
    const lines = (raw ?? []) as LineInput[];
    if (lines.length > 200) throw new QuoteError("A quote can have at most 200 items.");
    await c.query("delete from quote_lines where organization_id = $1 and quote_id = $2", [tenantId, quoteId]);
    let subtotal = 0;
    // A quote is in the business currency; a product priced in another one is refused.
    const currency = await businessCurrencyOf(c, tenantId);
    for (const line of lines) {
      const sku = typeof line.sku === "string" ? line.sku.trim() : "";
      const quantity = Number(line.quantity);
      if (!sku) throw new QuoteError("Every item needs a SKU.");
      if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 100_000) {
        throw new QuoteError(`Quantity for ${sku} must be a whole number above 0.`);
      }
      const variant = (
        await c.query<{ id: string; price_minor: number | null; name: string | null; currency: string }>(
          `select v.id, v.price_minor, v.currency, coalesce(nullif(p.name_ar, ''), p.name_en) as name
             from variants v join products p on p.id = v.product_id
            where v.organization_id = $1 and v.sku = $2`,
          [tenantId, sku],
        )
      ).rows[0];
      if (!variant) throw new QuoteError(`No product with SKU ${sku}.`);
      if (variant.currency !== currency) {
        throw new QuoteError(
          `${sku} is priced in ${variant.currency}, but quotes are in the business currency, ${currency}. Set its price in ${currency} first.`,
        );
      }
      const price =
        line.unitPriceMinor === undefined || line.unitPriceMinor === null || line.unitPriceMinor === ""
          ? variant.price_minor
          : Number(line.unitPriceMinor);
      if (price === null || !Number.isInteger(price) || price < 0) {
        throw new QuoteError(`Set a price for ${sku} (it has none in the catalogue).`);
      }
      subtotal += price * quantity;
      await c.query(
        `insert into quote_lines (organization_id, quote_id, variant_id, sku, description, quantity, unit_price_minor, line_total_minor)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [tenantId, quoteId, variant.id, sku, textOrNull(line.description, 300) ?? variant.name, quantity, price, price * quantity],
      );
    }
    const d = discount === undefined || discount === null || discount === "" ? 0 : Number(discount);
    if (!Number.isInteger(d) || d < 0) throw new QuoteError("discountMinor must be a whole number of piastres, 0 or more.");
    if (d > subtotal) throw new QuoteError("The discount can't be more than the subtotal.");
    await c.query(
      `update quotes set subtotal_minor = $3, discount_minor = $4, total_minor = $5,
              currency = $6, updated_at = now()
        where organization_id = $1 and id = $2`,
      [tenantId, quoteId, subtotal, d, subtotal - d, currency],
    );
  }

  private async load(c: PoolClient, tenantId: string, id: string): Promise<Quote> {
    const row = (await c.query(`${QUOTE_SELECT} where q.organization_id = $1 and q.id = $2`, [tenantId, id])).rows[0];
    if (!row) throw new QuoteError("Quote not found.", 404);
    const lines = (
      await c.query(
        `select id, variant_id, sku, description, quantity, unit_price_minor, line_total_minor
           from quote_lines where organization_id = $1 and quote_id = $2 order by sku`,
        [tenantId, id],
      )
    ).rows.map((l) => ({
      id: l.id,
      variantId: l.variant_id,
      sku: l.sku,
      description: l.description,
      quantity: l.quantity,
      unitPriceMinor: Number(l.unit_price_minor),
      lineTotalMinor: Number(l.line_total_minor),
    }));
    return { ...toQuote(row), lines };
  }
}

const QUOTE_SELECT = `select q.*, to_char(q.valid_until, 'YYYY-MM-DD') as valid_until_text,
                             cu.full_name as customer_name, cu.phone as customer_phone
                        from quotes q left join customers cu on cu.id = q.customer_id`;

function toQuote(r: Record<string, unknown>): Omit<Quote, "lines"> {
  return {
    id: r.id as string,
    quoteNumber: r.quote_number as string,
    customerId: (r.customer_id as string | null) ?? null,
    customerName: (r.customer_name as string | null) ?? null,
    customerPhone: (r.customer_phone as string | null) ?? null,
    leadId: (r.lead_id as string | null) ?? null,
    status: r.status as QuoteStatus,
    currency: r.currency as string,
    subtotalMinor: Number(r.subtotal_minor),
    discountMinor: Number(r.discount_minor),
    totalMinor: Number(r.total_minor),
    validUntil: (r.valid_until_text as string | null) ?? null,
    notes: (r.notes as string | null) ?? null,
    lostReason: (r.lost_reason as string | null) ?? null,
    orderId: (r.order_id as string | null) ?? null,
    approvalId: (r.approval_id as string | null) ?? null,
    sentAt: (r.sent_at as Date | null) ?? null,
    createdAt: r.created_at as Date,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidOrNull = (v: unknown) => (typeof v === "string" && UUID.test(v) ? v : null);
const textOrNull = (v: unknown, max: number) => (typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : null);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000).toISOString().slice(0, 10);
function dateOr(v: unknown, fallback: string): string {
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  return fallback;
}
