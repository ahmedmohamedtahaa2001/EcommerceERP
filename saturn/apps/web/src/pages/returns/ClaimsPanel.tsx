import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { createClaim, listClaims, stepClaim, type Claim, type ClaimToOpen } from "../../lib/api/claims";
import { problemMessage } from "../../lib/api/problem-message";
import { useCan } from "../../lib/auth/use-can";
import { toMinor } from "../../lib/filters";
import { formatDate, formatMoney, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Card, EmptyState, ErrorState, Input, Modal, Select, Skeleton, Table, Tag, TD, TH, THead, TR, useToast } from "../../components/ui";

type Step = "sent" | "accepted" | "refused" | "dropped";
const TONES = { open: "warning", sent: "info", accepted: "success", refused: "alert", dropped: "neutral", closed: "neutral" } as const;

/** Claims against couriers: damage waiting for one, then each claim until the courier's answer. */
export function ClaimsPanel() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canWrite = useCan("orders:write");
  const q = useQuery({ queryKey: ["claims"], queryFn: listClaims });
  // A claim for damage found at inspection, or (`null` return) one a person starts by order number.
  const [opening, setOpening] = useState<Pick<ClaimToOpen, "orderId" | "orderNumber"> & { returnId: string | null } | null>(null);
  const [order, setOrder] = useState("");
  const [type, setType] = useState("lost");
  const [moving, setMoving] = useState<{ claim: Claim; to: Step } | null>(null);
  const [amount, setAmount] = useState("");
  const [text, setText] = useState("");
  const close = () => { setOpening(null); setMoving(null); };
  const minor = toMinor(amount);
  const save = useMutation({
    mutationFn: () => opening
      ? createClaim({ orderId: opening.orderId || order, type: opening.returnId ? "damaged" : type, description: text, amountMinor: minor ?? null, returnId: opening.returnId })
      : stepClaim(moving!.claim.id, { to: moving!.to, ...(minor !== undefined ? { amountMinor: minor } : {}), ...(text.trim() ? { answer: text } : {}) }),
    onSuccess: () => { close(); showToast("success", t("claims.saved")); void qc.invalidateQueries({ queryKey: ["claims"] }); },
    onError: (e) => showToast("error", problemMessage(e, t("claims.error"))),
  });
  const start = (claim: Claim, to: Step) => {
    setAmount(to === "sent" && claim.claimedMinor !== null ? String(claim.claimedMinor / 100) : "");
    setText("");
    setMoving({ claim, to });
  };

  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isLoading || !q.data) return <Skeleton className="h-40" />;
  const { claims, toOpen } = q.data;
  const needsAmount = moving?.to === "sent" || moving?.to === "accepted";
  const needsText = opening !== null || moving?.to === "refused" || moving?.to === "dropped";
  const fresh = opening !== null && opening.returnId === null;
  const ready = (!fresh || order.trim() !== "") && (!needsAmount || (minor ?? 0) > 0) && (!needsText || text.trim().length >= 3) && (amount.trim() === "" || minor !== undefined);
  const carrier = (name: string | null) => (name === null ? "—" : name === "bosta" ? t("claims.bosta") : name);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-body2 text-ink-600">{t("claims.hint")}</p>
        {canWrite ? <Button variant="outlined" onClick={() => { setAmount(""); setText(""); setOrder(""); setOpening({ orderId: "", orderNumber: "", returnId: null }); }}>{t("claims.new")}</Button> : null}
      </div>
      {toOpen.length > 0 ? (
        <Card className="p-4">
          <h2 className="mb-2 font-semibold">{t("claims.toOpen", { n: formatNumber(toOpen.length) })}</h2>
          <ul role="list" className="divide-y divide-ink-200">
            {toOpen.map((r) => (
              <li key={r.returnId} className="flex flex-wrap items-center justify-between gap-2 py-2 text-body2">
                <span>
                  <Link className="font-mono text-primary hover:underline" to={`/orders/${r.orderId}`}>{r.orderNumber}</Link>{" "}
                  {t("claims.units", { n: formatNumber(r.units), carrier: carrier(r.carrier) })}
                </span>
                {canWrite ? <Button size="sm" onClick={() => { setAmount(""); setText(""); setOpening(r); }}>{t("claims.openOne")}</Button> : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <Card className="p-0">
        {claims.length === 0 ? <EmptyState title={t("claims.empty")} description={t("claims.emptyHint")} /> : (
          <Table ariaLabel={t("claims.title")}>
            <THead><TR><TH>{t("claims.order")}</TH><TH>{t("claims.what")}</TH><TH>{t("claims.asked")}</TH><TH>{t("claims.agreed")}</TH><TH>{t("claims.status")}</TH><TH /></TR></THead>
            <tbody>
              {claims.map((c) => (
                <TR key={c.id}>
                  <TD>
                    {c.orderId ? <Link className="font-mono text-primary hover:underline" to={`/orders/${c.orderId}`}>{c.orderNumber}</Link> : "—"}
                    <span className="block text-caption text-ink-600">{carrier(c.carrier)} <bdi dir="ltr">{c.trackingNumber}</bdi></span>
                  </TD>
                  <TD className="max-w-sm whitespace-pre-wrap">
                    <span className="font-medium">{t(`claims.type.${c.type}`)}</span>
                    <span className="block text-caption text-ink-600">{c.description}</span>
                  </TD>
                  <TD>{c.claimedMinor === null ? "—" : <bdi dir="ltr">{formatMoney(c.claimedMinor, c.currency ?? "EGP")}</bdi>}</TD>
                  <TD>{c.agreedMinor === null ? "—" : <bdi dir="ltr">{formatMoney(c.agreedMinor, c.currency ?? "EGP")}</bdi>}</TD>
                  <TD>
                    <Tag tone={TONES[c.status]}>{t(`claims.state.${c.status}`)}</Tag>
                    <span className="block text-caption text-ink-600">{c.answer ?? formatDate(c.sentAt ?? c.createdAt)}</span>
                  </TD>
                  <TD>
                    {canWrite && (c.status === "open" || c.status === "sent") ? (
                      <div className="flex flex-wrap justify-end gap-1">
                        {c.status === "open" ? <Button size="sm" onClick={() => start(c, "sent")}>{t("claims.do.sent")}</Button> : (
                          <>
                            <Button size="sm" onClick={() => start(c, "accepted")}>{t("claims.do.accepted")}</Button>
                            <Button size="sm" variant="outlined" onClick={() => start(c, "refused")}>{t("claims.do.refused")}</Button>
                          </>
                        )}
                        <Button size="sm" variant="ghost" onClick={() => start(c, "dropped")}>{t("claims.do.dropped")}</Button>
                      </div>
                    ) : null}
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <Modal
        open={opening !== null || moving !== null}
        onClose={close}
        title={fresh ? t("claims.new") : opening ? t("claims.openTitle", { order: opening.orderNumber }) : moving ? t(`claims.do.${moving.to}`) : ""}
        footer={<Button loading={save.isPending} disabled={!ready} onClick={() => save.mutate()}>{t("claims.save")}</Button>}
      >
        <div className="flex flex-col gap-3">
          {fresh ? (
            <>
              <Input dir="ltr" label={t("claims.orderNumber")} value={order} onChange={(e) => setOrder(e.target.value)} />
              <Select label={t("claims.what")} value={type} onChange={(e) => setType(e.target.value)}
                options={["lost", "false_delivered", "damaged"].map((value) => ({ value, label: t(`claims.type.${value}`) }))} />
            </>
          ) : null}
          {opening || moving?.to === "sent" ? <p className="text-body2 text-ink-700">{t("claims.notSent")}</p> : null}
          {moving?.to === "accepted" ? <p className="text-body2 text-ink-700">{t("claims.noMoney")}</p> : null}
          {opening || needsAmount ? (
            <Input inputMode="decimal" dir="ltr" value={amount} onChange={(e) => setAmount(e.target.value)}
              label={t(moving?.to === "accepted" ? "claims.amountAgreed" : opening ? "claims.amountLater" : "claims.amountAsked")} />
          ) : null}
          <label className="flex flex-col gap-1 text-body2 text-ink-800">
            {t(opening ? "claims.describe" : needsText ? "claims.reason" : "claims.answer")}
            <textarea rows={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)}
              className="rounded-sm border border-ink-300 bg-surface px-3 py-2 text-body2 text-ink-900" />
          </label>
        </div>
      </Modal>
    </div>
  );
}
