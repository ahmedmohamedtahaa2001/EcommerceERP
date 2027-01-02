import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { checkTemplates, getTemplates, type TemplateOverview, type TemplateState } from "../../lib/api/connections";
import { problemMessage } from "../../lib/api/problem-message";
import { formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { useWhatsAppStatus } from "./WhatsAppCard";
import { Button, Card, ErrorState, Skeleton, Table, Tag, TD, TH, THead, TR, useToast } from "../../components/ui";

const TONE = {
  ready: "success", not_checked: "warning", old: "warning", missing: "alert", other_language: "alert",
  not_approved: "alert", wrong_values: "alert", needs_more: "alert",
} as const satisfies Record<TemplateState, string>;
const STATUSES = ["APPROVED", "PENDING", "REJECTED", "PAUSED", "DISABLED"];

export function TemplateStateTag({ use }: { use: Pick<TemplateOverview["uses"][number], "state" | "status"> }) {
  const t = useT();
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Tag tone={TONE[use.state]}>{t(`tpl.state.${use.state}`)}</Tag>
      {use.state === "not_approved" && use.status ? <span className="text-caption text-ink-600">{statusWord(use.status, t)}</span> : null}
    </span>
  );
}

/** A word Meta adds later is shown as Meta writes it. */
const statusWord = (status: string, t: ReturnType<typeof useT>) => (STATUSES.includes(status) ? t(`tpl.status.${status}`) : status);

/** What Meta says about the templates SATURN uses. Shown once Meta's WhatsApp is connected. */
export function TemplatesCard() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const q = useQuery({ queryKey: ["message-templates"], queryFn: getTemplates });
  const whatsapp = useWhatsAppStatus().data;
  // Whoever carries messages now has no templates.
  const notNeeded = whatsapp?.providers.find((p) => p.id === whatsapp.active)?.capabilities.templates === false;
  const check = useMutation({
    mutationFn: checkTemplates,
    onSuccess: (r) => {
      qc.setQueryData(["message-templates"], r);
      showToast("success", t("tpl.done"));
    },
    onError: (e) => showToast("error", problemMessage(e, t("conn.error"))),
  });
  if (q.isLoading) return <Skeleton className="h-32" />;
  if (!q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  if (!d.connected) {
    return notNeeded ? (
      <Card className="p-4">
        <h2 className="text-heading6 font-semibold text-ink-900">{t("tpl.title")}</h2>
        <p className="text-body2 text-ink-600">{t("tpl.notNeeded")}</p>
      </Card>
    ) : null;
  }
  const place = (p: string) => (p.startsWith("recipe:") ? t(`rc.${p.slice(7)}.title`) : t(`tpl.place.${p}`));

  return (
    <Card className="space-y-4 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="text-heading6 font-semibold text-ink-900">{t("tpl.title")}</h2>
          <p className="text-body2 text-ink-600">{t("tpl.hint")}</p>
          <p className="text-caption text-ink-500">{d.checkedAt ? t("tpl.checked", { when: formatRelative(d.checkedAt) }) : t("tpl.never")}</p>
        </div>
        <Button size="sm" variant="outlined" loading={check.isPending} disabled={!d.hasAccount} onClick={() => check.mutate()}>{t("tpl.check")}</Button>
      </div>
      {notNeeded ? <p role="status" className="rounded-md bg-info-light px-3 py-2 text-body2 text-info-dark">{t("tpl.idle")}</p> : null}
      {d.apiNotice ? <p role="alert" className="text-body2 text-warning">{t(`tpl.api.${d.apiNotice}`)}</p> : null}
      {!d.hasAccount ? <p className="text-body2 text-warning">{t("tpl.noAccount")}</p> : null}
      <h3 className="font-semibold">{t("tpl.used")}</h3>
      {d.uses.length === 0 ? <p className="text-body2 text-ink-600">{t("tpl.noUses")}</p> : (
        <Table ariaLabel={t("tpl.used")}>
          <THead><TR><TH>{t("tpl.col.place")}</TH><TH>{t("tpl.col.name")}</TH><TH>{t("tpl.col.state")}</TH></TR></THead>
          <tbody>
            {d.uses.map((u) => (
              <TR key={`${u.place}:${u.name}`}>
                <TD>{place(u.place)}{u.on === false ? <span className="block text-caption text-ink-500">{t("tpl.off")}</span> : null}</TD>
                <TD><code dir="ltr" className="break-all">{u.name}</code></TD>
                <TD><TemplateStateTag use={u} /></TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
      {d.checkedAt ? (
        <details>
          <summary className="cursor-pointer text-body2 text-primary">{t("tpl.all")}</summary>
          {d.templates.length === 0 ? <p className="mt-2 text-body2 text-ink-600">{t("tpl.none")}</p> : (
            <Table ariaLabel={t("tpl.all")}>
              <THead><TR><TH>{t("tpl.col.name")}</TH><TH>{t("tpl.col.language")}</TH><TH>{t("tpl.col.state")}</TH><TH>{t("tpl.col.category")}</TH><TH>{t("tpl.col.text")}</TH></TR></THead>
              <tbody>
                {d.templates.map((x) => (
                  <TR key={`${x.name} ${x.language}`}>
                    <TD><code dir="ltr" className="break-all">{x.name}</code></TD>
                    <TD dir="ltr">{x.language}</TD>
                    <TD><Tag tone={x.status === "APPROVED" ? "success" : x.status === "PENDING" ? "warning" : "alert"}>{statusWord(x.status, t)}</Tag></TD>
                    <TD dir="ltr">{x.category ?? "—"}</TD>
                    <TD className="max-w-md text-caption"><span dir="auto">{x.body ?? "—"}</span></TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          )}
        </details>
      ) : null}
    </Card>
  );
}
