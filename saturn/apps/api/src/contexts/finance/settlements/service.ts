import { withOrg } from "../../../infrastructure/supabase/with-org";
import { normalizeCurrency } from "@saturn/shared";
import { createHash } from "node:crypto";

import type { Pool, PoolClient } from "pg";

import { codOutstanding, orderHandedOver } from "../payments/collection-sql";
import { recomputeCollections, type CollectionChange } from "./collections";

export type DeductionType =
  "delivery_fee" | "return_fee" | "cod_commission" | "storage" | "other";

export const DEDUCTION_TYPES: DeductionType[] = [
  "delivery_fee",
  "return_fee",
  "cod_commission",
  "storage",
  "other",
];

export interface SettlementLine {
  trackingNumber: string;
  amountMinor: number;
  /** As the statement says; null when it names none (the matched order's, else the business currency). */
  currency: string | null;
  deductionType?: DeductionType;
  deductionMinor?: number;
  /** Order number or store reference, when the statement has one. */
  orderRef?: string;
}

export interface SettlementParser {
  carrier: string;
  /** Returns the lines in a file, or null when this carrier is not the
   * file's format. */
  parse(content: string): SettlementLine[] | null;
  /** `parse`, with what an import needs besides the lines. */
  read(content: string): ParsedStatement | null;
}

export interface ParsedStatement {
  lines: SettlementLine[];
  /** Each line's row in the file (the header is row 1), for messages. */
  rows: number[];
  /** Rows with money but no tracking number: maybe a totals row, so not imported. */
  rowsWithoutTracking: number;
}

type Delimiter = "\t" | ";" | ",";

/** A file has one delimiter: the one its header uses most, outside quotes. */
function delimiterOf(header: string): Delimiter {
  const outside = header.replace(/"[^"]*"/g, "");
  const count = (d: Delimiter) => outside.split(d).length - 1;
  return (["\t", ";", ","] as const).reduce((best, d) => (count(d) > count(best) ? d : best));
}

/** Splits one CSV row, keeping quoted cells ("1,250.50") whole; null when a quote is never closed. */
function splitCsv(line: string, delimiter: Delimiter): string[] | null {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === delimiter) {
      cells.push(cell.trim());
      cell = "";
    } else cell += ch;
  }
  cells.push(cell.trim());
  return quoted ? null : cells;
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, " ").trim();

/** Column names courier statements use (English and Arabic), normalised. */
const ALIASES = {
  tracking: ["tracking", "tracking number", "tracking no", "awb", "waybill", "رقم التتبع", "رقم الشحنة", "البوليصة"],
  orderRef: ["order", "order ref", "order reference", "business reference", "reference", "رقم الطلب", "المرجع"],
  /** The cash the courier says it collected: used when present. */
  collected: ["collected", "collected amount", "cash collected", "المبلغ المحصل"],
  cod: ["cod", "cod amount", "التحصيل", "قيمة التحصيل"],
  shipping: ["shipping", "shipping fee", "shipping fees", "delivery fee", "delivery fees", "مصاريف الشحن", "رسوم الشحن"],
  codFee: ["cod fee", "cod fees", "cod commission", "collection fee", "عمولة التحصيل", "رسوم التحصيل"],
  returnFee: ["return fee", "return fees", "rto fee", "رسوم المرتجع"],
  currency: ["currency", "العملة"],
} as const;

/** "Insurance fee", "fees", "رسوم التأمين": a fee, even when we don't know its type. */
const FEE_COLUMN = /(^| )(fees?|charges?|commission)$|^(ال)?(رسوم|مصاريف|عمولة)( |$)|^(إجمالي|اجمالي) (ال)?(رسوم|مصاريف)/;
/** Such a column may be the sum of the others. */
const FEE_SUM = /^(fees?|charges?|(ال)?(رسوم|مصاريف))$|(^| )total( |$)|^(إجمالي|اجمالي) /;

/** Amounts are stored as 32-bit integers. */
const MAX_MINOR = 2_147_483_647;
const POUND_WORDS = /(EGP|LE|ج\.?م|جنيه)/i;

/** The currency a cell names; the Egyptian pound also as جنيه, ج.م, LE or L.E. Null when unknown. */
function namedCurrency(cell: string): string | null {
  return /^(جنيه|ج\.?م\.?|l\.?e\.?)$/i.test(cell) ? "EGP" : normalizeCurrency(cell);
}

/** Money in pounds ("1,250.50", "EGP 90") → piastres; 0 when empty, null when it can't be read. */
function poundsToMinor(raw: string | undefined): number | null {
  const clean = (raw ?? "").replace(new RegExp(POUND_WORDS, "gi"), "").replace(/\s/g, "").replace(/,(?=\d{3}\b)/g, "");
  if (clean === "" || clean === "-") return 0;
  if (!/^-?\d+(\.\d{1,2})?$/.test(clean)) return null;
  const minor = Math.round(Number(clean) * 100);
  return Math.abs(minor) <= MAX_MINOR ? minor : null;
}

/** A whole number of piastres; 0 when empty, null when it can't be read ("150.75", "15,000"). */
function wholeMinor(raw: string | undefined): number | null {
  const clean = (raw ?? "").trim();
  if (clean === "" || clean === "-") return 0;
  if (!/^-?\d+$/.test(clean)) return null;
  const minor = Number(clean);
  return Math.abs(minor) <= MAX_MINOR ? minor : null;
}

/** "2, 7, 9 … (+12)": enough to find the rows, short enough for a message. */
function shortList(values: ReadonlyArray<string | number>, max = 10): string {
  const shown = values.slice(0, max).map((v) => String(v).slice(0, 40)).join(", ");
  return values.length > max ? `${shown} … (+${values.length - max})` : shown;
}

/**
 * Parser for courier statements. Understands two shapes:
 *
 * - the courier's own export (Bosta-style): one row per parcel with columns
 *   such as Tracking Number, COD, Shipping Fees, COD Fees, Return Fees — in
 *   pounds, English or Arabic headers; each fee becomes its own line;
 * - SATURN's simple format: tracking, amount (piastres), currency,
 *   deduction_type, deduction_amount.
 *
 * Returns null when the file has no tracking column or no column with the
 * cash collected ("net" is not one: the fees are already taken out of it).
 * Throws `settlement-unreadable` when an amount, a fee or a currency can't be
 * read: a wrong number must never be saved, not even as 0.
 */
export function csvSettlementParser(carrier: string): SettlementParser {
  return {
    carrier,
    parse: (content) => readStatement(content)?.lines ?? null,
    read: readStatement,
  };
}

/** Reads one row's cells; null when an amount can't be read. */
type RowReader = (cols: string[], trackingNumber: string, currency: string | null) => SettlementLine[] | null;

function readStatement(content: string): ParsedStatement | null {
  const rows = content.replace(/^\uFEFF/, "").split(/\r?\n/);
  const headerRow = rows.findIndex((row) => row.trim() !== "");
  if (headerRow === -1) return null;
  const delimiter = delimiterOf(rows[headerRow]!);
  const header = (splitCsv(rows[headerRow]!, delimiter) ?? []).map(norm);
  const find = (names: readonly string[]) => header.findIndex((h) => names.includes(h));
  const tracking = find(ALIASES.tracking);
  if (tracking === -1) return null;
  const currencyIndex = find(ALIASES.currency);

  /** `money`: the columns with amounts and fees. `others`: the rest `read` uses. */
  const readRows = (money: number[], others: number[], read: RowReader): ParsedStatement => {
    const lastUsed = Math.max(tracking, currencyIndex, ...money, ...others);
    const out: ParsedStatement = { lines: [], rows: [], rowsWithoutTracking: 0 };
    const unreadable = new Set<number>();
    /** Empty cells after the last header, per row. */
    const extras = new Map<number, number>();
    for (let i = headerRow + 1; i < rows.length; i++) {
      const number = i + 1; // as a spreadsheet shows it
      const cols = splitCsv(rows[i]!, delimiter);
      if (cols !== null && cols.every((cell) => cell === "")) continue;
      // An open quote, or more values than headers (an unquoted 15,000): the
      // cells no longer line up with their columns. In a comma file even an
      // empty extra cell counts: "T1,1,900,300," hides a split 1,900. Not
      // detectable: a split amount in a row that also leaves out its last cell.
      if (
        cols === null ||
        cols.slice(header.length).some((cell) => cell !== "") ||
        (delimiter === "," && cols.length > header.length)
      ) {
        unreadable.add(number);
        continue;
      }
      extras.set(number, Math.max(cols.length - header.length, 0));
      const trackingNumber = cols[tracking] ?? "";
      if (!trackingNumber) {
        if (money.some((index) => !/^[-0.,\s]*$/.test(cols[index] ?? ""))) out.rowsWithoutTracking += 1;
        continue;
      }
      const named = currencyIndex === -1 ? "" : (cols[currencyIndex] ?? "");
      const currency = namedCurrency(named);
      // A row that stops before a column we use doesn't say "0" there.
      const parsed = cols.length <= lastUsed || (named !== "" && currency === null) ? null : read(cols, trackingNumber, currency);
      if (parsed === null) {
        unreadable.add(number);
        continue;
      }
      out.lines.push(...parsed);
      out.rows.push(...parsed.map(() => number));
    }
    // Semicolon and tab files: rows longer by a different number of empty cells
    // are not lined up. When all are longer the same way, the file is just wider.
    if (new Set(extras.values()).size > 1) {
      for (const [number, extra] of extras) if (extra > 0) unreadable.add(number);
    }
    if (unreadable.size > 0) {
      throw unreadableRows([...unreadable].sort((x, y) => x - y), "Some amounts or currencies in the file can't be read");
    }
    return out;
  };

  // SATURN's simple format (amounts already in piastres).
  const simpleAmount = header.indexOf("amount");
  if (simpleAmount !== -1) {
    const deductionIndex = header.indexOf("deduction type");
    const deductionAmountIndex = header.indexOf("deduction amount");
    const money = [simpleAmount, ...(deductionAmountIndex === -1 ? [] : [deductionAmountIndex])];
    return readRows(money, [deductionIndex], (cols, trackingNumber, currency) => {
      const amountMinor = wholeMinor(cols[simpleAmount]);
      const deductionMinor = deductionAmountIndex === -1 ? 0 : wholeMinor(cols[deductionAmountIndex]);
      if (amountMinor === null || deductionMinor === null) return null;
      const named = (deductionIndex === -1 ? "" : (cols[deductionIndex] ?? "")) as DeductionType;
      // A fee of a type we don't know is still a fee.
      const deductionType = DEDUCTION_TYPES.includes(named) ? named : deductionMinor !== 0 ? "other" : null;
      return [{ trackingNumber, amountMinor, currency, ...(deductionType ? { deductionType, deductionMinor } : {}) }];
    });
  }

  // The courier's own export (amounts in pounds).
  const collected = find(ALIASES.collected);
  const cod = collected === -1 ? find(ALIASES.cod) : collected;
  if (cod === -1) return null;
  const orderRef = find(ALIASES.orderRef);
  const fees = (
    [
      [find(ALIASES.shipping), "delivery_fee"],
      [find(ALIASES.codFee), "cod_commission"],
      [find(ALIASES.returnFee), "return_fee"],
    ] as Array<[number, DeductionType]>
  ).filter(([index]) => index !== -1);
  // Fee columns of no known type are never dropped silently. A sum counts only
  // when the file doesn't list its parts.
  const unnamed = header.flatMap((h, index) => (FEE_COLUMN.test(h) && index !== cod && !fees.some(([known]) => known === index) ? [index] : []));
  const parts = unnamed.filter((index) => !FEE_SUM.test(header[index]!));
  const others = fees.length > 0 || parts.length > 0 ? parts : unnamed.slice(0, 1);
  return readRows([cod, ...fees.map(([index]) => index), ...others], [orderRef], (cols, trackingNumber, named) => {
    const ref = orderRef === -1 ? "" : (cols[orderRef] ?? "");
    // "500 EGP" names its currency too. With none named, the order's (or
    // the business's) is used when the line is saved.
    const inPounds = POUND_WORDS.test(cols[cod] ?? "");
    if (inPounds && named !== null && named !== "EGP") return null;
    const base = { trackingNumber, currency: named ?? (inPounds ? "EGP" : null), ...(ref ? { orderRef: ref } : {}) };
    const amountMinor = poundsToMinor(cols[cod]);
    if (amountMinor === null) return null;
    const parcel: SettlementLine[] = [{ ...base, amountMinor }];
    for (const [index, type] of fees) {
      const fee = poundsToMinor(cols[index]);
      if (fee === null) return null;
      if (fee !== 0) parcel.push({ ...base, amountMinor: 0, deductionType: type, deductionMinor: Math.abs(fee) });
    }
    let other = 0;
    for (const index of others) {
      const fee = poundsToMinor(cols[index]);
      if (fee === null) return null;
      other += Math.abs(fee);
    }
    if (other > 0) parcel.push({ ...base, amountMinor: 0, deductionType: "other", deductionMinor: other });
    return parcel;
  });
}

function unreadableRows(numbers: number[], what: string): SettlementError {
  const rows = shortList(numbers);
  return new SettlementError(`${what} (rows ${rows}). Nothing was imported.`, 400, "settlement-unreadable", {
    rows,
    count: String(numbers.length),
  });
}

/** What to do with lines that repeat earlier ones, or add cash or a fee to an order that already has it. */
export type RepeatChoice = "skip" | "count";

export interface SettlementImportResult {
  /** Null when nothing was saved: every line with money was a repeat, and repeats were skipped. */
  fileId: string | null;
  imported: number;
  matched: number;
  unmatched: number;
  duplicate: boolean;
  totalDeductionMinor: number;
  /** Orders in this file whose COD payment is now reported collected in full. */
  collected: number;
  /** Orders in this file whose COD payment is now collected in part. */
  partial: number;
  /** Orders that were collected and no longer are (the courier reversed cash). */
  reopened: number;
  /** Orders with more cash reported than was due. */
  overCollected: number;
  /** Lines with cash in another currency than the order's payment: saved, not counted. */
  otherCurrency: number;
  /** Matched orders with no COD payment: their cash is saved, not counted. */
  noCodPayment: number;
  /** Lines left out with `repeats: "skip"`: identical ones, added cash and added fees. */
  skippedRepeats: number;
  /** Orders that already had cash from another file; this file's was added to it (`repeats: "count"`). */
  addedToEarlier: number;
  /** Rows with money but no tracking number: not imported. */
  rowsWithoutTracking: number;
}

export interface SettlementImportInput {
  content: string;
  carrier: string;
  /** Needed only when lines repeat earlier ones, or add cash or a fee to an order that already has it. */
  repeats?: RepeatChoice;
}

/** An import and what its audit entry records besides the counts. */
export interface SettlementImportDetails {
  result: SettlementImportResult;
  /** Payments whose status or collected amount changed. */
  changes: CollectionChange[];
  /** Lines left out, with their cash and fees: the only record of them. */
  skipped: Array<{
    trackingNumber: string; orderId: string | null; currency: string; amountMinor: number;
    feeType: DeductionType | null; feeMinor: number;
  }>;
}

const NOTHING_IMPORTED: Omit<SettlementImportResult, "fileId" | "duplicate"> = {
  imported: 0, matched: 0, unmatched: 0, totalDeductionMinor: 0,
  collected: 0, partial: 0, reopened: 0, overCollected: 0,
  otherCurrency: 0, noCodPayment: 0, skippedRepeats: 0, addedToEarlier: 0, rowsWithoutTracking: 0,
};

const DEADLOCK = "40P01";
const MAX_ATTEMPTS = 3;

export class SettlementError extends Error {
  readonly statusCode: number;
  readonly code?: string;
  readonly problemParams?: Record<string, string>;
  constructor(message: string, statusCode = 422, code?: string, problemParams?: Record<string, string>) {
    super(message);
    this.name = "SettlementError";
    this.statusCode = statusCode;
    if (code) this.code = code;
    if (problemParams) this.problemParams = problemParams;
  }
}

/** Couriers whose statement columns were confirmed for this business; none by default. */
async function approvedCarriers(client: PoolClient, tenantId: string): Promise<string[]> {
  const { rows } = await client.query<{ carrier: string }>(
    `select carrier from courier_statement_approvals where organization_id = $1 and revoked_at is null order by carrier`, [tenantId]);
  return rows.map((r) => r.carrier);
}

export class SettlementService {
  constructor(
    private readonly deps: {
      pool: Pool;
      clock: { now(): Date };
      parsers: SettlementParser[];
    },
  ) {}

  /**
   * Imports a settlement file. The file hash makes the import idempotent:
   * importing the same file twice creates no duplicates. A file with lines that
   * repeat earlier ones, with more cash for an order that already has some, or
   * with a fee an earlier file already has for the order, is refused (409 `settlement-repeats`) until a person says
   * whether to skip or count them. All or nothing.
   */
  async importFile(tenantId: string, input: SettlementImportInput): Promise<SettlementImportResult> {
    return (await this.importWithDetails(tenantId, input)).result;
  }

  /** `importFile`, with the payments it changed (for the audit entry). */
  async importWithDetails(tenantId: string, input: SettlementImportInput): Promise<SettlementImportDetails> {
    const parser = this.deps.parsers.find((p) => p.carrier === input.carrier);
    if (!parser) {
      throw new SettlementError(
        `No settlement parser for ${input.carrier}.`,
        400,
      );
    }
    // Before reading the file: nobody has confirmed what the courier's columns
    // mean. The database refuses too (migration 20261230000200).
    if (!(await withOrg(this.deps.pool, tenantId, (client) => approvedCarriers(client, tenantId))).includes(input.carrier)) {
      throw new SettlementError(
        "Statement imports are off for this courier until the meaning of its columns is confirmed. Nothing was saved.",
        409,
        "settlement-import-blocked",
      );
    }
    const statement = parser.read(input.content);
    if (statement === null) {
      throw new SettlementError(
        `The file does not look like a ${input.carrier} settlement file.`,
        400,
      );
    }
    const fileHash = createHash("sha256").update(input.content).digest("hex");
    for (let attempt = 1; ; attempt++) {
      try {
        return await withOrg(this.deps.pool, tenantId, (client) =>
          this.saveFile(client, tenantId, { ...input, fileHash, statement }),
        );
      } catch (error) {
        // A Shopify money refresh can lock the same payments in another order.
        // Postgres cancelled this import whole, so it is safe to run it again.
        if ((error as { code?: unknown }).code !== DEADLOCK || attempt >= MAX_ATTEMPTS) throw error;
      }
    }
  }

  private async saveFile(
    client: PoolClient,
    tenantId: string,
    input: SettlementImportInput & { fileHash: string; statement: ParsedStatement },
  ): Promise<SettlementImportDetails> {
    // One import per business at a time: two overlapping files must see each
    // other's lines in the repeat check.
    await client.query("select pg_advisory_xact_lock(hashtext('settlement-import:' || $1))", [tenantId]);
    const duplicateOf = async (): Promise<SettlementImportDetails | null> => {
      const { rows } = await client.query<{ id: string }>(
        `select id from settlement_files where organization_id=$1 and file_hash=$2`,
        [tenantId, input.fileHash],
      );
      return rows[0]
        ? { result: { ...NOTHING_IMPORTED, fileId: rows[0].id, duplicate: true }, changes: [], skipped: [] }
        : null;
    };
    const duplicate = await duplicateOf();
    if (duplicate) return duplicate;

    const { lines, rows: fileRows, rowsWithoutTracking } = input.statement;
    const matched = await this.matchLines(client, tenantId, lines);

    // Lines of earlier files for the same orders (this file has none yet).
    // By order, not tracking: one parcel can be spelled two ways.
    const earlier = await client.query<{
      order_id: string; amount_minor: number; currency: string; deduction_type: string | null; deduction_minor: number;
    }>(
      `select order_id, amount_minor, currency, deduction_type, deduction_minor
         from settlement_lines
        where organization_id = $1 and order_id = any($2::uuid[])`,
      [tenantId, [...new Set(matched.flatMap((l) => (l.orderId === null ? [] : [l.orderId])))]],
    );
    const seen = new Set(earlier.rows.map((r) =>
      repeatKey(r.order_id, r.amount_minor, r.currency, r.deduction_type, r.deduction_minor)));
    const earlierCash = new Set(earlier.rows.filter((r) => r.amount_minor > 0).map((r) => cashKey(r.order_id, r.currency)));
    const addsCash = (l: MatchedLine) =>
      l.orderId !== null && l.amountMinor > 0 && earlierCash.has(cashKey(l.orderId, l.currency));

    const earlierFees = new Set(
      earlier.rows.filter((r) => r.deduction_minor > 0).map((r) => feeKey(r.order_id, r.currency, r.deduction_type)));

    const undecided: MatchedLine[] = [];
    const fresh: MatchedLine[] = [];
    // Why each line needs a decision; a line counts once, for the first reason.
    const reasons = { identical: 0, added: 0, fees: 0 };
    const cash = new Set(earlierCash);
    for (const line of matched) {
      if (line.orderId === null || !carriesMoney(line)) {
        fresh.push(line);
        continue;
      }
      const type = line.deductionType ?? null;
      const fee = line.deductionMinor ?? 0;
      const key = repeatKey(line.orderId, line.amountMinor, line.currency, type, fee);
      const ofOrder = cashKey(line.orderId, line.currency);
      // Cash adds to earlier lines of this file too. Fees only to earlier
      // files: two parcels of one order each have their own.
      const reason = seen.has(key)
        ? "identical"
        : line.amountMinor > 0 && cash.has(ofOrder)
          ? "added"
          : fee > 0 && earlierFees.has(feeKey(line.orderId, line.currency, type))
            ? "fees"
            : null;
      if (reason) reasons[reason] += 1;
      (reason ? undecided : fresh).push(line);
      seen.add(key);
      if (line.amountMinor > 0) cash.add(ofOrder);
    }
    if (undecided.length > 0 && input.repeats === undefined) {
      const tracking = shortList([...new Set(undecided.map((l) => l.trackingNumber))]);
      throw new SettlementError(
        `${undecided.length} lines need a decision (${tracking}): ${reasons.identical} look the same as earlier ones, ` +
          `${reasons.added} add cash to an order that already has some, ` +
          `${reasons.fees} add a fee an earlier file already has for the order. ` +
          `Nothing was imported. Send the file again with repeats "skip" or "count".`,
        409,
        "settlement-repeats",
        {
          count: String(undecided.length),
          identical: String(reasons.identical),
          added: String(reasons.added),
          fees: String(reasons.fees),
          tracking,
        },
      );
    }
    const skipped = input.repeats === "skip" ? undecided : [];
    const saved = input.repeats === "skip" ? fresh : matched;
    const skippedForAudit = skipped.map((l) => ({
      trackingNumber: l.trackingNumber, orderId: l.orderId, currency: l.currency, amountMinor: l.amountMinor,
      feeType: l.deductionType ?? null, feeMinor: l.deductionMinor ?? 0,
    }));
    if (skipped.length > 0 && !saved.some(carriesMoney)) {
      // Nothing new. The file isn't kept, so it can still be sent with "count".
      return {
        result: { ...NOTHING_IMPORTED, fileId: null, duplicate: false, skippedRepeats: skipped.length, rowsWithoutTracking },
        changes: [],
        skipped: skippedForAudit,
      };
    }

    // Collected cash is a 32-bit sum: refuse by row what would not fit.
    const totals = new Map<string, number>();
    const addUp = (orderId: string, currency: string, amount: number) => {
      const key = cashKey(orderId, currency);
      totals.set(key, (totals.get(key) ?? 0) + amount);
    };
    for (const e of earlier.rows) addUp(e.order_id, e.currency, e.amount_minor);
    for (const l of saved) if (l.orderId !== null) addUp(l.orderId, l.currency, l.amountMinor);
    const tooLarge = matched.flatMap((l, i) =>
      l.orderId !== null && l.amountMinor !== 0 && Math.abs(totals.get(cashKey(l.orderId, l.currency)) ?? 0) > MAX_MINOR
        ? [fileRows[i]!]
        : [],
    );
    if (tooLarge.length > 0) {
      throw unreadableRows([...new Set(tooLarge)], "Some orders' collected amounts add up to more than can be saved");
    }

    const inserted = await client.query<{ id: string }>(
      `insert into settlement_files (organization_id, file_hash, carrier, line_count)
       values ($1,$2,$3,$4)
       on conflict (organization_id, file_hash) do nothing
       returning id`,
      [tenantId, input.fileHash, input.carrier, lines.length],
    );
    const fileId = inserted.rows[0]?.id;
    if (!fileId) {
      // Saved meanwhile by a writer that doesn't take the lock (an older version of the app).
      const other = await duplicateOf();
      if (other) return other;
      throw new Error("The settlement file could not be saved.");
    }

    for (const line of saved) {
      await client.query(
        `insert into settlement_lines
           (organization_id, file_id, tracking_number, order_id, amount_minor, currency, deduction_type, deduction_minor)
         values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          tenantId, fileId, line.trackingNumber, line.orderId, line.amountMinor, line.currency,
          line.deductionType ?? null, line.deductionMinor ?? 0,
        ],
      );
    }

    const orderIds = [...new Set(saved.flatMap((l) => (l.orderId === null ? [] : [l.orderId])))];
    const payments = await recomputeCollections(client, tenantId, orderIds);
    const byOrder = new Map(payments.map((p) => [p.orderId, p]));
    const count = (pick: (p: CollectionChange) => boolean) => payments.filter(pick).length;
    const matchedCount = saved.filter((l) => l.orderId !== null).length;
    return {
      result: {
        fileId,
        imported: saved.length,
        matched: matchedCount,
        unmatched: saved.length - matchedCount,
        duplicate: false,
        totalDeductionMinor: saved.reduce((sum, l) => sum + (l.deductionMinor ?? 0), 0),
        collected: count((p) => p.after.status === "collected"),
        partial: count((p) => p.after.status === "partially_collected"),
        reopened: count((p) => p.before.status === "collected" && p.after.status !== "collected"),
        overCollected: count((p) => p.after.collectedMinor > Math.max(p.amountMinor, 0)),
        otherCurrency: saved.filter((l) => {
          const payment = l.orderId === null ? undefined : byOrder.get(l.orderId);
          return payment !== undefined && l.amountMinor !== 0 && l.currency !== payment.currency;
        }).length,
        noCodPayment: orderIds.filter((id) => !byOrder.has(id)).length,
        skippedRepeats: skipped.length,
        addedToEarlier: new Set(saved.filter(addsCash).map((l) => l.orderId)).size,
        rowsWithoutTracking,
      },
      changes: payments.filter(
        (p) => p.before.status !== p.after.status || p.before.collectedMinor !== p.after.collectedMinor,
      ),
      skipped: skippedForAudit,
    };
  }

  /**
   * Finds each line's order: by SATURN shipment tracking, then the tracking
   * Shopify recorded on its fulfilment, then the order number / store
   * reference. When the best rule finds several orders, none is chosen.
   */
  private async matchLines(client: PoolClient, tenantId: string, lines: SettlementLine[]): Promise<MatchedLine[]> {
    const fallback = await defaultCurrency(client, tenantId);
    // A parcel's cash and fees are separate lines with the same reference.
    const found = new Map<string, { id: string; currency: string | null } | null>();
    const out: MatchedLine[] = [];
    for (const line of lines) {
      const key = JSON.stringify([line.trackingNumber, line.orderRef ?? ""]);
      let order = found.get(key);
      if (order === undefined) {
        const r = await client.query<{ id: string; currency: string | null }>(
          `with candidates as (
             select s.order_id as id, 1 as rank from shipments s
              where s.organization_id = $1 and s.tracking_number = $2
             union all
             select i.order_id, 2 from shopify_order_imports i
              where i.organization_id = $1 and i.tracking_number = $2
             union all
             select o.id, 3 from orders o
              where o.organization_id = $1 and $3::text <> ''
                and (o.order_number in ($3, '#' || $3) or o.previous_order_number = $3
                     or o.external_order_id = $3
                     or o.id in (select order_id from shopify_order_imports
                                  where organization_id = $1 and shopify_order_name in ($3, '#' || $3)))
           ), best as (
             select distinct id from candidates
              where id is not null
                and rank = (select min(rank) from candidates where id is not null)
           )
           select b.id, o.currency
             from best b left join orders o on o.organization_id = $1 and o.id = b.id`,
          [tenantId, line.trackingNumber, line.orderRef ?? ""],
        );
        order = r.rows.length === 1 ? r.rows[0]! : null;
        found.set(key, order);
      }
      out.push({ ...line, orderId: order?.id ?? null, currency: line.currency ?? order?.currency ?? fallback });
    }
    return out;
  }

  /**
   * Daily reconciliation: expected COD vs what statements report collected,
   * both in the business currency only.
   * `remittedMinor` is null: SATURN does not record the courier's transfers.
   */
  async reconcile(
    tenantId: string,
    date: Date,
  ): Promise<{
    date: string;
    currency: string;
    expectedMinor: number;
    collectedMinor: number;
    remittedMinor: null;
    unmatched: number;
    varianceMinor: number;
  }> {
    const dayStart = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
    );
    const dayEnd = new Date(dayStart.getTime() + 24 * 3600 * 1000);
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const currency = await defaultCurrency(client, tenantId);
      const expected = await client.query<{ total: string }>(
        `select coalesce(sum(p.amount_minor),0)::text as total
           from payments p join orders o on o.organization_id=p.organization_id and o.id=p.order_id
          where p.organization_id=$1 and p.method='cod' and p.currency=$4
            and o.created_at >= $2 and o.created_at < $3`,
        [tenantId, dayStart, dayEnd, currency],
      );
      const collected = await client.query<{ total: string }>(
        `select coalesce(sum(amount_minor),0)::text as total
           from settlement_lines sl join settlement_files f on f.id=sl.file_id
          where sl.organization_id=$1 and sl.order_id is not null and sl.currency=$4
            and f.imported_at >= $2 and f.imported_at < $3`,
        [tenantId, dayStart, dayEnd, currency],
      );
      const unmatched = await client.query<{ total: string }>(
        `select count(*)::text as total
           from settlement_lines sl join settlement_files f on f.id=sl.file_id
          where sl.organization_id=$1 and sl.order_id is null
            and f.imported_at >= $2 and f.imported_at < $3`,
        [tenantId, dayStart, dayEnd],
      );
      const expectedMinor = Number(expected.rows[0]?.total ?? 0);
      const collectedMinor = Number(collected.rows[0]?.total ?? 0);
      return {
        date: dayStart.toISOString().slice(0, 10),
        currency,
        expectedMinor,
        collectedMinor,
        remittedMinor: null,
        unmatched: Number(unmatched.rows[0]?.total ?? 0),
        varianceMinor: collectedMinor - expectedMinor,
      };
    });
  }

  /**
   * COD reconciliation for orders delivered in a date range: what each COD
   * order should bring in, what the courier's statements report collected, the
   * courier's fees, and the gap. Orders with no cash reported yet are "unpaid"
   * with how long they've waited; statement lines that matched no order are
   * listed too. The summary adds up the business currency only; other
   * currencies have their own totals.
   */
  async report(
    tenantId: string,
    range: { from: string; to: string },
  ): Promise<CodReport> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const currency = await defaultCurrency(client, tenantId);
      // At most one COD payment per order (payments_order_cod_key).
      const r = await client.query<{
        id: string; order_number: string; currency: string; expected: number; paid: number; outstanding: number;
        fees: string | null; other_currency_lines: string; delivered_at: Date; tracking: string | null; customer: string | null;
      }>(
        `with delivered as (
           select o.id, o.order_number, p.currency, cu.full_name as customer,
                  coalesce((select max(e.created_at) from order_events e
                             where e.organization_id = o.organization_id and e.order_id = o.id
                               and e.to_status = 'delivered'), o.updated_at) as delivered_at,
                  p.amount_minor as expected, p.collected_minor as paid, ${codOutstanding("p")} as outstanding
             from orders o
             join payments p on p.organization_id = o.organization_id and p.order_id = o.id and p.method = 'cod'
             left join customers cu on cu.organization_id = o.organization_id and cu.id = o.customer_id
            where o.organization_id = $1 and ${orderHandedOver("o")}
              -- Nothing due and nothing collected: nothing to reconcile.
              and not (p.amount_minor <= 0 and p.collected_minor = 0)
         )
         select d.*,
                -- No fee on any statement: not known, never 0.
                (select sum(sl.deduction_minor) from settlement_lines sl
                  where sl.organization_id = $1 and sl.order_id = d.id and sl.currency = d.currency
                    and (sl.deduction_type is not null or sl.deduction_minor <> 0)) as fees,
                (select count(*) from settlement_lines sl
                  where sl.organization_id = $1 and sl.order_id = d.id and sl.currency <> d.currency) as other_currency_lines,
                (select s.tracking_number from shipments s where s.organization_id = $1 and s.order_id = d.id
                  order by s.created_at desc limit 1) as tracking
           from delivered d
          where d.delivered_at >= $2::date and d.delivered_at < ($3::date + 1)
          order by d.delivered_at`,
        [tenantId, range.from, range.to],
      );
      const now = this.deps.clock.now().getTime();
      const orders: CodOrderRow[] = r.rows.map((row) => {
        const { expected, paid } = row;
        const status: CodOrderRow["status"] =
          paid <= 0 ? "unpaid" : paid === expected ? "paid" : paid < expected ? "short" : "over";
        return {
          orderId: row.id,
          orderNumber: row.order_number,
          customerName: row.customer,
          trackingNumber: row.tracking,
          currency: row.currency,
          deliveredAt: row.delivered_at.toISOString(),
          daysWaiting: status === "unpaid" ? Math.floor((now - row.delivered_at.getTime()) / 86_400_000) : 0,
          expectedMinor: expected,
          paidMinor: paid,
          feesMinor: row.fees === null ? null : Number(row.fees),
          differenceMinor: paid - expected,
          outstandingMinor: row.outstanding,
          overMinor: Math.max(paid - Math.max(expected, 0), 0),
          otherCurrencyLines: Number(row.other_currency_lines),
          status,
        };
      });
      const unmatched = await client.query<{ tracking_number: string; currency: string; amount_minor: string; deduction_minor: string | null; imported_at: Date }>(
        `select sl.tracking_number, sl.currency, sl.amount_minor, sl.deduction_minor, f.imported_at
           from settlement_lines sl join settlement_files f on f.organization_id = sl.organization_id and f.id = sl.file_id
          where sl.organization_id = $1 and sl.order_id is null
          order by f.imported_at desc limit 200`,
        [tenantId],
      );
      const others = [...new Set(orders.map((o) => o.currency))].filter((c) => c !== currency).sort();
      return {
        importsAllowedFor: await approvedCarriers(client, tenantId),
        summary: summarize(currency, orders),
        otherCurrencies: others.map((c) => summarize(c, orders)),
        orders,
        unmatched: unmatched.rows.map((u) => ({
          trackingNumber: u.tracking_number,
          currency: u.currency,
          amountMinor: Number(u.amount_minor),
          feeMinor: Number(u.deduction_minor ?? 0),
          importedAt: u.imported_at.toISOString(),
        })),
      };
    });
  }
}

async function defaultCurrency(client: PoolClient, tenantId: string): Promise<string> {
  const { rows } = await client.query<{ default_currency: string }>(
    "select default_currency from organizations where id = $1",
    [tenantId],
  );
  return rows[0]?.default_currency ?? "EGP";
}

type MatchedLine = SettlementLine & { orderId: string | null; currency: string };

const cashKey = (orderId: string, currency: string) => `${orderId} ${currency}`;

const feeKey = (orderId: string, currency: string, type: string | null) => `${orderId} ${currency} ${type ?? ""}`;

const carriesMoney = (line: SettlementLine) => line.amountMinor !== 0 || (line.deductionMinor ?? 0) !== 0;

/** Lines with the same key can't be told apart: maybe a repeat, maybe a second collection. */
function repeatKey(orderId: string, amountMinor: number, currency: string, feeType: string | null, feeMinor: number): string {
  return JSON.stringify([orderId, amountMinor, currency, feeType ?? "", feeMinor]);
}

/** Totals of one currency's orders. An over-collected order never covers another's shortage. */
function summarize(currency: string, all: readonly CodOrderRow[]): CodSummary {
  const orders = all.filter((o) => o.currency === currency);
  const sum = (pick: (o: CodOrderRow) => number) => orders.reduce((t, o) => t + pick(o), 0);
  const of = (status: CodOrderRow["status"]) => orders.filter((o) => o.status === status);
  const outstanding = (rows: CodOrderRow[]) => rows.reduce((t, o) => t + o.outstandingMinor, 0);
  return {
    currency,
    orders: orders.length,
    expectedMinor: sum((o) => o.expectedMinor),
    paidMinor: sum((o) => o.paidMinor),
    feesMinor: sum((o) => o.feesMinor ?? 0),
    feesUnknownOrders: orders.filter((o) => o.feesMinor === null).length,
    netMinor: sum((o) => o.paidMinor - (o.feesMinor ?? 0)),
    unpaidOrders: of("unpaid").length,
    unpaidMinor: outstanding(of("unpaid")),
    shortOrders: of("short").length,
    shortMinor: outstanding(of("short")),
    overOrders: of("over").length,
    overMinor: sum((o) => o.overMinor),
  };
}

export interface CodOrderRow {
  orderId: string;
  orderNumber: string;
  customerName: string | null;
  trackingNumber: string | null;
  currency: string;
  deliveredAt: string;
  daysWaiting: number;
  expectedMinor: number;
  /** Reported collected by the courier's statements, in the payment's currency. */
  paidMinor: number;
  /** Null: no statement gives this order's fee. */
  feesMinor: number | null;
  differenceMinor: number;
  /** Still to collect; never below zero. */
  outstandingMinor: number;
  /** Collected beyond the amount due. */
  overMinor: number;
  /** Statement lines in another currency: not in any amount here. */
  otherCurrencyLines: number;
  status: "paid" | "short" | "over" | "unpaid";
}

export interface CodSummary {
  currency: string;
  orders: number;
  expectedMinor: number;
  paidMinor: number;
  /** The fees that are known. */
  feesMinor: number;
  feesUnknownOrders: number;
  /** Reported collected minus known fees: what the courier should transfer, not what it did. */
  netMinor: number;
  unpaidOrders: number;
  unpaidMinor: number;
  shortOrders: number;
  shortMinor: number;
  overOrders: number;
  overMinor: number;
}

export interface CodReport {
  /** The business currency. */
  summary: CodSummary;
  /** One summary per other currency; never added to the first. */
  otherCurrencies: CodSummary[];
  orders: CodOrderRow[];
  unmatched: Array<{ trackingNumber: string; currency: string; amountMinor: number; feeMinor: number; importedAt: string }>;
  /** Couriers whose statements may be imported; none until their columns are confirmed. */
  importsAllowedFor: string[];
}
