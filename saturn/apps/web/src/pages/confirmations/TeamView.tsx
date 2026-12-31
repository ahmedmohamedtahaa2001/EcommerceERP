import { useQuery } from "@tanstack/react-query";

import { getCallTeam } from "../../lib/api/call-queue";
import { formatNumber, formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Card, EmptyState, ErrorState, Skeleton, StatCard, Table, Tag, TD, TH, THead, TR } from "../../components/ui";

/** Who has what, who is behind and what everybody did today. A caller sees their own line. */
export function TeamView({ canMove, onShow, onMove }: {
  canMove: boolean;
  /** Open the list of this person's customers. */
  onShow: (owner: string, late: boolean) => void;
  /** Move customers of this person; null: nobody's. */
  onMove: (from: string | null, name?: string | null) => void;
}) {
  const t = useT();
  const team = useQuery({ queryKey: ["confirmations", "team"], queryFn: getCallTeam, refetchInterval: 30_000 });
  if (team.isError && !team.data) return <Card className="p-0"><ErrorState error={team.error} onRetry={() => void team.refetch()} /></Card>;
  if (!team.data) return <Skeleton className="h-48" />;
  const { people, free } = team.data;
  const n = formatNumber;
  return (
    <div className="space-y-4">
      {free ? (
        <section aria-label={t("call.team.free")} className="kpi-strip grid grid-cols-2 lg:grid-cols-4">
          <StatCard label={t("call.team.free")} value={n(free.open)} />
          <StatCard label={t("call.team.freeDue")} value={n(free.due)} />
          <StatCard label={t("call.team.lateAll")} value={n(free.late + people.reduce((a, p) => a + p.late, 0))} />
          <StatCard label={t("call.team.onPhone")} value={n(people.filter((p) => p.onCall !== null).length)} />
        </section>
      ) : null}
      {canMove && free && free.open > 0 ? <Button variant="outlined" onClick={() => onMove(null)}>{t("call.team.handOut")}</Button> : null}
      <Card className="p-0">
        {people.length === 0 ? <EmptyState title={t(free ? "call.team.empty" : "call.team.notCaller")} /> : (
          <Table ariaLabel={t("call.filter.team")}>
            <THead>
              <TR>
                <TH>{t("call.move.to")}</TH>
                <TH>{t("call.team.now")}</TH>
                <TH>{t("call.team.open")}</TH>
                <TH>{t("call.team.due")}</TH>
                <TH>{t("call.team.late")}</TH>
                <TH>{t("call.team.decide")}</TH>
                <TH>{t("call.team.today")}</TH>
                <TH>{t("confirm.col.actions")}</TH>
              </TR>
            </THead>
            <tbody>
              {people.map((p) => (
                <TR key={p.userId}>
                  <TD className="font-semibold text-ink-900">{p.name ?? "—"}</TD>
                  <TD className="whitespace-nowrap">
                    {p.onCall ? <Tag tone="success">{t("call.team.onCall", { order: p.onCall })}</Tag>
                      : <span className="text-caption text-ink-600">{p.lastCallAt ? t("call.team.lastCall", { when: formatRelative(p.lastCallAt) }) : t("call.team.noCall")}</span>}
                  </TD>
                  <TD>{n(p.open)}</TD>
                  <TD>{n(p.due)}</TD>
                  <TD>{p.late > 0 ? <Tag tone="alert">{n(p.late)}</Tag> : n(0)}</TD>
                  <TD>{n(p.decide)}</TD>
                  <TD className="whitespace-nowrap">{t("call.report.person", { calls: n(p.callsToday), c: n(p.confirmedToday), x: n(p.cancelledToday) })}</TD>
                  <TD>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outlined" onClick={() => onShow(p.userId, p.late > 0)}>{t(p.late > 0 ? "call.team.showLate" : "call.team.show")}</Button>
                      {canMove && p.open > 0 ? <Button size="sm" variant="ghost" onClick={() => onMove(p.userId, p.name)}>{t("call.team.move")}</Button> : null}
                    </div>
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}
