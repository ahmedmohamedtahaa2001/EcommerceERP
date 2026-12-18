import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";

import { exportLibraryReport, listLibrary, runLibraryReport, type LibraryReport } from "../../lib/api/report-library";
import { filenameFromDisposition } from "../../lib/api/download";
import { problemMessage } from "../../lib/api/problem-message";
import { useLocale, useT } from "../../lib/i18n";
import { formatDate, formatMoney, formatNumber, isoDay } from "../../lib/format";
import { Button, Card, EmptyState, ErrorState, PageHeader, Skeleton, Table, TD, TH, THead, TR, useToast } from "../../components/ui";

const CATEGORIES: LibraryReport["category"][] = ["sales", "delivery", "customers", "stock", "team", "money"];
// Local calendar day: a UTC date is yesterday's after midnight in Cairo.
const day = isoDay;

/**
 * Report library (Bosla comparison): reports named by the question they
 * answer. Pick a question, a period, read the answer, download it as Excel.
 */
export function ReportLibraryPage() {
  const t = useT();
  const { locale } = useLocale();
  const { showToast } = useToast();
  const library = useQuery({ queryKey: ["report-library"], queryFn: listLibrary, staleTime: Infinity });
  const [selected, setSelected] = useState<string | null>(null);
  const [from, setFrom] = useState(() => day(new Date(Date.now() - 29 * 86_400_000)));
  const [to, setTo] = useState(() => day(new Date()));
  const report = library.data?.reports.find((r) => r.id === selected) ?? null;
  const result = useQuery({
    queryKey: ["report-library", selected, from, to],
    queryFn: () => runLibraryReport(selected!, from, to),
    enabled: selected !== null,
  });
  const download = useMutation({
    mutationFn: (format: "xlsx" | "csv") => exportLibraryReport(selected!, from, to, format, locale),
    onSuccess: ({ blob, disposition }) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filenameFromDisposition(disposition, `${selected}.xlsx`);
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
    onError: (e) => showToast("error", problemMessage(e, t("lib.error"))),
  });
  const grouped = useMemo(
    () => CATEGORIES.map((c) => ({ c, items: (library.data?.reports ?? []).filter((r) => r.category === c) })),
    [library.data],
  );

  const cell = (type: string, v: string | number | null) => {
    if (v === null) return "—";
    if (type === "money") return formatMoney(Number(v));
    if (type === "percent") return `${formatNumber(Number(v))}%`;
    if (type === "number") return formatNumber(Number(v));
    if (type === "date") return formatDate(String(v), undefined, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
    return String(v);
  };

  return (
    <div className="space-y-6">
      <PageHeader title={t("lib.title")} description={t("lib.description")} />
      {library.isLoading ? <Skeleton className="h-40" /> : null}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <nav aria-label={t("lib.title")} className="space-y-4">
          {grouped.map(({ c, items }) =>
            items.length === 0 ? null : (
              <div key={c}>
                <h2 className="mb-2 text-caption font-bold uppercase text-ink-500">{t(`lib.cat.${c}`)}</h2>
                <ul className="space-y-1">
                  {items.map((r) => (
                    <li key={r.id}>
                      <button
                        type="button"
                        onClick={() => setSelected(r.id)}
                        aria-current={selected === r.id ? "true" : undefined}
                        className={`w-full rounded px-3 py-2 text-start text-body2 ${
                          selected === r.id ? "bg-primary text-on-accent" : "bg-surface hover:bg-ink-100"
                        }`}
                      >
                        {locale === "ar" ? r.question.ar : r.question.en}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ),
          )}
        </nav>
        <Card className="min-w-0 p-4">
          {!report ? (
            <EmptyState title={t("lib.pick")} description={t("lib.pickHint")} />
          ) : (
            <div className="space-y-4">
              <h2 className="text-heading6 font-semibold">{locale === "ar" ? report.question.ar : report.question.en}</h2>
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex flex-col text-caption text-ink-600">
                  {t("lib.from")}
                  <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)}
                    className="h-10 rounded border border-ink-300 bg-surface px-2 text-body2" />
                </label>
                <label className="flex flex-col text-caption text-ink-600">
                  {t("lib.to")}
                  <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)}
                    className="h-10 rounded border border-ink-300 bg-surface px-2 text-body2" />
                </label>
                <Button disabled={download.isPending || !result.data} onClick={() => download.mutate("xlsx")}>
                  {t("lib.excel")}
                </Button>
                <Button variant="outlined" disabled={download.isPending || !result.data} onClick={() => download.mutate("csv")}>
                  CSV
                </Button>
              </div>
              {result.isError ? (
                <ErrorState error={result.error} onRetry={() => void result.refetch()} />
              ) : result.isLoading || !result.data ? (
                <Skeleton className="h-40" />
              ) : result.data.rows.length === 0 ? (
                <EmptyState title={t("lib.empty")} />
              ) : (
                <>
                  <p className="text-caption text-ink-500">{t("lib.rows", { n: formatNumber(result.data.rows.length) })}</p>
                  <Table ariaLabel={locale === "ar" ? report.question.ar : report.question.en} zebra>
                    <THead>
                      <TR>
                        {result.data.columns.map((c) => <TH key={c.key}>{locale === "ar" ? c.label.ar : c.label.en}</TH>)}
                      </TR>
                    </THead>
                    <tbody>
                      {result.data.rows.slice(0, 500).map((row, i) => (
                        <TR key={i}>
                          {result.data.columns.map((c) => <TD key={c.key}>{cell(c.type, row[c.key] ?? null)}</TD>)}
                        </TR>
                      ))}
                    </tbody>
                  </Table>
                </>
              )}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
