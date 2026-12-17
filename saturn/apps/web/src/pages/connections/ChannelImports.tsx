import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { listChannelImports, retryChannelImport } from "../../lib/api/connections";
import { problemMessage } from "../../lib/api/problem-message";
import { useT } from "../../lib/i18n";
import { formatRelative } from "../../lib/format";
import { Button, Card, Table, Tag, TD, TH, THead, TR, useToast } from "../../components/ui";

/** Orders received from Salla / EasyOrders, with failures and a retry. */
export function ChannelImports() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const list = useQuery({ queryKey: ["channel-imports"], queryFn: listChannelImports });
  const retry = useMutation({
    mutationFn: retryChannelImport,
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["channel-imports"] });
      showToast(r.status === "imported" ? "success" : "error", r.status === "imported" ? t("imp.imported") : (r.errorDetail ?? t("conn.error")));
    },
    onError: (e) => showToast("error", problemMessage(e, t("conn.error"))),
  });
  const rows = list.data?.imports ?? [];
  if (rows.length === 0) return null;
  return (
    <Card className="p-4">
      <h2 className="mb-3 text-heading6 font-semibold">{t("imp.title")}</h2>
      <Table ariaLabel={t("imp.title")}>
        <THead>
          <TR>
            <TH>{t("imp.col.channel")}</TH>
            <TH>{t("imp.col.ref")}</TH>
            <TH>{t("imp.col.status")}</TH>
            <TH>{t("imp.col.when")}</TH>
            <TH><span className="sr-only">{t("imp.col.action")}</span></TH>
          </TR>
        </THead>
        <tbody>
          {rows.map((r) => (
            <TR key={r.id}>
              <TD>{r.provider}</TD>
              <TD className="font-mono">{r.externalNumber ?? r.externalId}</TD>
              <TD>
                <Tag tone={r.status === "imported" ? "success" : r.status === "failed" ? "alert" : "neutral"}>
                  {t(`imp.status.${r.status}`)}
                </Tag>
                {r.errorDetail ? <div className="mt-1 text-caption text-alert">{r.errorDetail}</div> : null}
              </TD>
              <TD>{formatRelative(r.createdAt)}</TD>
              <TD>
                {r.orderId ? (
                  <Link className="text-primary underline" to={`/orders/${encodeURIComponent(r.orderId)}`}>{t("imp.open")}</Link>
                ) : r.status === "failed" ? (
                  <Button size="sm" variant="outlined" disabled={retry.isPending} onClick={() => retry.mutate(r.id)}>
                    {t("imp.retry")}
                  </Button>
                ) : null}
              </TD>
            </TR>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}
