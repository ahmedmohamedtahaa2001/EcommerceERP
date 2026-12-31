/** One cell: quoted, and never read as a formula by a spreadsheet. */
const cell = (value: string | number | null) => {
  const text = value === null ? "" : String(value);
  return `"${(typeof value === "string" && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
};
export const toCsv = (rows: (string | number | null)[][]): string => `\ufeff${rows.map((r) => r.map(cell).join(",")).join("\r\n")}`;

export function saveCsv(name: string, rows: (string | number | null)[][]): void {
  const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}
