import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getAlertChecks, saveAlertChecks, type AlertCheck } from "../../lib/api/alerts";
import { problemMessage } from "../../lib/api/problem-message";
import { useCan } from "../../lib/auth/use-can";
import { formatNumber, formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Card, Table, Tag, TD, TH, THead, TR, useToast } from "../../components/ui";

/** The limits SATURN checks by itself; whoever may change settings sets them here. */
export function AlertChecksCard() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canEdit = useCan("settings:write");
  const q = useQuery({ queryKey: ["alerts", "checks"], queryFn: getAlertChecks });
  const [draft, setDraft] = useState<AlertCheck[] | null>(null);
  const checks = draft ?? q.data?.checks ?? [];
  const save = useMutation({
    mutationFn: () => saveAlertChecks(Object.fromEntries(checks.map((c) => [c.key, { on: c.on, limit: c.limit, ...(c.hours !== undefined ? { hours: c.hours } : {}) }]))),
    onSuccess: () => { setDraft(null); void qc.invalidateQueries({ queryKey: ["alerts"] }); showToast("success", t("alerts.checks.saved")); },
    onError: (e) => showToast("error", problemMessage(e, t("alerts.error"))),
  });
  if (checks.length === 0) return null;
  const set = (key: string, change: Partial<AlertCheck>) => setDraft(checks.map((c) => (c.key === key ? { ...c, ...change } : c)));
  const number = (c: AlertCheck, field: "limit" | "hours", label: string) => (
    <input type="number" min={field === "hours" ? 1 : 0} aria-label={label} disabled={!canEdit || !c.on} value={c[field] ?? 0}
      onChange={(e) => set(c.key, { [field]: Math.trunc(Number(e.target.value)) })}
      className="h-9 w-20 rounded border border-ink-300 bg-surface px-2 disabled:opacity-50" />
  );
  return (
    <Card className="p-4">
      <h2 className="font-semibold">{t("alerts.checks.title")}</h2>
      <p className="mb-2 text-body2 text-ink-600">{t("alerts.checks.hint")}</p>
      <Table ariaLabel={t("alerts.checks.title")}>
        <THead><TR><TH>{t("alerts.checks.what")}</TH><TH>{t("alerts.checks.above")}</TH><TH>{t("alerts.checks.now")}</TH></TR></THead>
        <tbody>
          {checks.map((c) => (
            <TR key={c.key}>
              <TD>
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary" checked={c.on} disabled={!canEdit} onChange={(e) => set(c.key, { on: e.target.checked })} />
                  {t(`alerts.checks.${c.key}`)}
                </label>
                {c.hours !== undefined ? (
                  <span className="mt-1 flex items-center gap-2 text-caption text-ink-600">
                    {t("alerts.checks.after")} {number(c, "hours", t("alerts.checks.hours"))} {t("alerts.checks.hours")}
                  </span>
                ) : null}
              </TD>
              <TD>{number(c, "limit", t("alerts.checks.limitOf", { what: t(`alerts.checks.${c.key}`) }))}</TD>
              <TD>
                {!c.on ? <span className="text-ink-600">{t("alerts.checks.off")}</span> : c.value === null ? <span className="text-ink-600">{t("alerts.checks.notYet")}</span> : (
                  <Tag tone={c.breached ? "alert" : "success"} title={c.checkedAt ? formatRelative(c.checkedAt) : ""}>{formatNumber(c.value)}</Tag>
                )}
              </TD>
            </TR>
          ))}
        </tbody>
      </Table>
      {canEdit && draft ? (
        <div className="mt-3 flex gap-2">
          <Button loading={save.isPending} onClick={() => save.mutate()}>{t("alerts.checks.save")}</Button>
          <Button variant="ghost" onClick={() => setDraft(null)}>{t("alerts.checks.cancel")}</Button>
        </div>
      ) : null}
    </Card>
  );
}
