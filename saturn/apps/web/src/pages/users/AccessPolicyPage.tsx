import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getAccessPolicy, setAccessPolicy } from "../../lib/api/access-policy";
import { problemMessage } from "../../lib/api/problem-message";
import { formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { useRoleName } from "../../lib/role-name";
import { Button, Card, ConfirmDialog, ErrorState, PageHeader, Skeleton, Table, Tag, TD, TH, THead, TR, useToast } from "../../components/ui";

/** What each role can do today and under the approved rules, and the owner's switch between them. */
export function AccessPolicyPage() {
  const t = useT();
  const name = useRoleName();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [asking, setAsking] = useState(false);
  const q = useQuery({ queryKey: ["access-policy"], queryFn: getAccessPolicy });
  const other = q.data?.policy === "approved" ? "current" : "approved";
  const change = useMutation({
    mutationFn: () => setAccessPolicy(other),
    onSuccess: () => {
      showToast("success", t(`access.done.${other}`));
      // The signed-in person's own rights changed too: start the console again with them.
      void qc.invalidateQueries();
      window.location.reload();
    },
    onError: (e) => showToast("error", problemMessage(e, t("users.saveFailed"))),
    onSettled: () => setAsking(false),
  });
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64" />;
  const { policy, roles, programsThatCancel } = q.data;
  const things = Object.keys(roles[0]?.current ?? {});
  const affected = roles.filter((r) => r.people > 0 && things.some((k) => r.current[k] !== r.approved[k]));
  return (
    <div className="space-y-6">
      <PageHeader title={t("access.title")} description={t("access.description")}
        actions={<Button {...(policy === "current" ? {} : { variant: "outlined" as const })} onClick={() => setAsking(true)}>{t(`access.switch.${other}`)}</Button>} />
      <p className="text-body2 text-ink-900"><Tag tone={policy === "approved" ? "success" : "neutral"}>{t(`access.policy.${policy}`)}</Tag> {t("access.noMoves")}</p>
      {programsThatCancel.length > 0 ? <p className="text-body2 text-ink-700">{t("access.programs", { names: programsThatCancel.join("، ") })}</p> : null}
      <Card className="p-0">
        <Table ariaLabel={t("access.title")}>
          <THead><tr><TH>{t("users.col.role")}</TH>{things.map((k) => <TH key={k}>{t(`access.thing.${k}`)}</TH>)}</tr></THead>
          <tbody>
            {roles.map((r) => (
              <TR key={r.role}>
                <TD><div className="font-semibold text-ink-900">{name(r)}</div><div className="text-caption text-ink-600">{t("access.people", { n: formatNumber(r.people) })}</div></TD>
                {things.map((k) => {
                  const [from, to] = [r.current[k]!, r.approved[k]!];
                  return (
                    <TD key={k} className={from === to ? "text-ink-600" : "font-semibold text-ink-900"}>
                      {from === to ? t(`access.value.${from}`) : t("access.change", { from: t(`access.value.${from}`), to: t(`access.value.${to}`) })}
                    </TD>
                  );
                })}
              </TR>
            ))}
          </tbody>
        </Table>
      </Card>
      <ConfirmDialog open={asking} onClose={() => setAsking(false)} onConfirm={() => change.mutate()} loading={change.isPending}
        title={t(`access.switch.${other}`)} confirmLabel={t(`access.switch.${other}`)}
        body={<p>{t("access.confirm", { roles: affected.map((r) => name(r)).join("، ") || "—" })}</p>} />
    </div>
  );
}
