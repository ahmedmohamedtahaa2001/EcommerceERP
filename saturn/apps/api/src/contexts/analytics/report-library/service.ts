import type { Pool } from "pg";
import * as XLSX from "xlsx";

import { maskPhones } from "@saturn/shared";
import { currentPhoneAccess } from "../../../infrastructure/supabase/request-context";

import { resolveRange } from "../../finance/finance/service";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { reportById, type ReportDefinition } from "./catalogue";

export class ReportNotFoundError extends Error {
  readonly statusCode = 404;
  readonly code = "report-not-found";
}

export interface ReportResult {
  id: string;
  from: string;
  to: string;
  columns: ReportDefinition["columns"];
  rows: Record<string, string | number | null>[];
}

const MAX_RANGE_DAYS = 366;

/** Runs library reports and exports them as Excel or CSV. */
export class ReportLibraryService {
  constructor(private readonly pool: Pool) {}

  definition(id: string): ReportDefinition {
    const def = reportById(id);
    if (!def) throw new ReportNotFoundError("No such report.");
    return def;
  }

  async run(tenantId: string, id: string, from: unknown, to: unknown): Promise<ReportResult> {
    const def = this.definition(id);
    const range = resolveRange(from, to);
    const days = (Date.parse(range.to) - Date.parse(range.from)) / 86_400_000;
    if (days > MAX_RANGE_DAYS) {
      throw Object.assign(new Error("The period can be at most one year."), { statusCode: 422 });
    }
    const rows = await withOrg(this.pool, tenantId, async (c) =>
      (await c.query(def.sql, [tenantId, range.from, range.to])).rows as Record<string, unknown>[],
    );
    return {
      id,
      ...range,
      columns: def.columns,
      // Hidden here too, because an Excel file is built from it.
      rows: (maskPhones(rows, currentPhoneAccess()) as typeof rows).map((r) =>
        Object.fromEntries(
          def.columns.map((col) => {
            const v = r[col.key];
            if (v === null || v === undefined) return [col.key, null];
            if (col.type === "date") return [col.key, v instanceof Date ? v.toISOString().slice(0, 10) : String(v)];
            if (col.type === "text") return [col.key, String(v)];
            return [col.key, Number(v)];
          }),
        ),
      ),
    };
  }

  /** The report as an .xlsx workbook (money in pounds) or CSV, headers in the chosen language. */
  export(result: ReportResult, def: ReportDefinition, format: "xlsx" | "csv", lang: "ar" | "en"): Buffer {
    const header = def.columns.map((c) => c.label[lang]);
    const body = result.rows.map((r) =>
      def.columns.map((c) => {
        const v = r[c.key];
        if (v === null || v === undefined) return "";
        if (c.type === "money") return Math.round(Number(v)) / 100;
        return v;
      }),
    );
    const sheet = XLSX.utils.aoa_to_sheet([header, ...body]);
    if (format === "csv") {
      // Leading BOM so Excel opens Arabic CSV correctly; formulas neutralized.
      const csv = XLSX.utils.sheet_to_csv(sheet).split("\n").map(neutralizeFormulaLine).join("\n");
      return Buffer.from(`${String.fromCharCode(0xfeff)}${csv}`, "utf8");
    }
    sheet["!cols"] = header.map((h) => ({ wch: Math.max(12, h.length + 2) }));
    const book = XLSX.utils.book_new();
    if (lang === "ar") book.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(book, sheet, def.id.slice(0, 31));
    return XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
  }
}

/** Cells starting with = + - @ would run as formulas when opened; prefix them with '. */
function neutralizeFormulaLine(line: string): string {
  return line
    .split(",")
    .map((cell) => (/^"?[=+@]/.test(cell) || /^"?-[^0-9]/.test(cell) ? `'${cell}` : cell))
    .join(",");
}
