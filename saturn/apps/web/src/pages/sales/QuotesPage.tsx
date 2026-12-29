import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { listCustomers } from "../../lib/api/customers";
import { filenameFromDisposition } from "../../lib/api/download";
import { problemMessage } from "../../lib/api/problem-message";
import {
  acceptQuote,
  createQuote,
  exportQuote,
  listQuotes,
  loseQuote,
  sendQuote,
  type Quote,
  type QuoteStatus,
} from "../../lib/api/sales";
import { useLocale, useT } from "../../lib/i18n";
import { useCan } from "../../lib/auth/use-can";
import { formatDate, formatMoney } from "../../lib/format";
import { Button, Card, EmptyState, Input, Modal, PageHeader, Skeleton, Table, Tag, TD, TH, THead, TR, useToast, ErrorState } from "../../components/ui";

const STATUS_TONE: Record<QuoteStatus, "neutral" | "warning" | "info" | "success" | "alert" | "secondary"> = {
  draft: "neutral",
  pending_approval: "warning",
  approved: "info",
  sent: "info",
  accepted: "success",
  lost: "alert",
  expired: "secondary",
};
const toMinor = (s: string) => Math.round(Number(s.replace(",", ".")) * 100);

/**
 * Quotations (Botopia comparison): build an offer from the catalogue for a
 * wholesale customer, send it as Excel, and turn it into an order when they
 * accept. Discounts above the limit go to a manager first.
 */
export function QuotesPage() {
  const t = useT();
  const canWrite = useCan("orders:write");
  const { locale } = useLocale();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState("");
  const [accepting, setAccepting] = useState<Quote | null>(null);
  const creating = params.get("new") === "1";
  const list = useQuery({ queryKey: ["quotes", status], queryFn: () => listQuotes(status || undefined) });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["quotes"] });
  const onError = (e: unknown) => showToast("error", problemMessage(e, t("q.error")));

  const send = useMutation({
    mutationFn: sendQuote,
    onSuccess: (q) => {
      refresh();
      showToast(q.status === "pending_approval" ? "warning" : "success", t(q.status === "pending_approval" ? "q.needsApproval" : "q.sent"));
    },
    onError,
  });
  const lose = useMutation({
    mutationFn: (q: Quote) => loseQuote(q.id, window.prompt(t("q.lostReason")) ?? ""),
    onSuccess: refresh,
    onError,
  });
  const download = useMutation({
    mutationFn: (q: Quote) => exportQuote(q.id, locale),
    onSuccess: ({ blob, disposition }) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filenameFromDisposition(disposition, "quote.xlsx");
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
    onError,
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("q.title")}
        description={t("q.description")}
        actions={canWrite ? <Button onClick={() => setParams({ new: "1" })}>{t("q.new")}</Button> : undefined}
      />
      <div className="flex flex-wrap gap-2">
        {["", "draft", "pending_approval", "sent", "accepted", "lost", "expired"].map((s) => (
          <Button key={s || "all"} size="sm" variant={status === s ? "primary" : "outlined"} onClick={() => setStatus(s)}>
            {s ? t(`q.status.${s}`) : t("q.all")}
          </Button>
        ))}
      </div>
      <Card className="p-0">
        {list.isError && list.data === undefined ? (
<ErrorState error={list.error} onRetry={() => void list.refetch()} />
) : list.isLoading ? (
          <Skeleton className="m-4 h-40" />
        ) : (list.data?.quotes ?? []).length === 0 ? (
          <EmptyState title={t("q.empty")} description={t("q.emptyHint")} />
        ) : (
          <Table ariaLabel={t("q.title")}>
            <THead>
              <TR>
                <TH>{t("q.col.number")}</TH>
                <TH>{t("q.col.customer")}</TH>
                <TH>{t("q.col.total")}</TH>
                <TH>{t("q.col.status")}</TH>
                <TH>{t("q.col.valid")}</TH>
                <TH>{t("q.col.actions")}</TH>
              </TR>
            </THead>
            <tbody>
              {list.data!.quotes.map((q) => (
                <TR key={q.id}>
                  <TD className="font-mono">{q.quoteNumber}</TD>
                  <TD>
                    <div>{q.customerName ?? "—"}</div>
                    <span dir="ltr" className="text-caption text-ink-500">{q.customerPhone}</span>
                  </TD>
                  <TD>
                    {formatMoney(q.totalMinor, q.currency)}
                    {q.discountMinor > 0 ? (
                      <div className="text-caption text-ink-500">{t("q.discountOf", { amount: formatMoney(q.discountMinor, q.currency) })}</div>
                    ) : null}
                  </TD>
                  <TD><Tag tone={STATUS_TONE[q.status]}>{t(`q.status.${q.status}`)}</Tag></TD>
                  <TD>{q.validUntil ? formatDate(q.validUntil, undefined, { dateStyle: "medium", timeZone: "UTC" }) : "—"}</TD>
                  <TD>
                    <div className="flex flex-wrap gap-2">
                      {canWrite && ["draft", "approved"].includes(q.status) ? (
                        <Button size="sm" disabled={send.isPending} onClick={() => send.mutate(q.id)}>{t("q.send")}</Button>
                      ) : null}
                      {canWrite && q.status === "sent" ? (
                        <Button size="sm" onClick={() => setAccepting(q)}>{t("q.accept")}</Button>
                      ) : null}
                      <Button size="sm" variant="outlined" disabled={download.isPending} onClick={() => download.mutate(q)}>Excel</Button>
                      {canWrite && !["accepted", "lost"].includes(q.status) ? (
                        <Button size="sm" variant="text" onClick={() => lose.mutate(q)}>{t("q.markLost")}</Button>
                      ) : null}
                      {q.orderId ? <Link className="text-primary underline" to={`/orders/${q.orderId}`}>{t("q.openOrder")}</Link> : null}
                    </div>
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {creating ? (
        <NewQuote
          leadId={params.get("leadId")}
          customerId={params.get("customerId")}
          onClose={() => setParams({})}
          onCreated={() => {
            refresh();
            setParams({});
          }}
        />
      ) : null}
      {accepting ? <AcceptQuote quote={accepting} onClose={() => setAccepting(null)} onDone={refresh} /> : null}
    </div>
  );
}

function NewQuote({ leadId, customerId, onClose, onCreated }: { leadId: string | null; customerId: string | null; onClose: () => void; onCreated: () => void }) {
  const t = useT();
  const { showToast } = useToast();
  const [search, setSearch] = useState("");
  const [customer, setCustomer] = useState<{ id: string; label: string } | null>(customerId ? { id: customerId, label: t("q.fromLead") } : null);
  const [lines, setLines] = useState([{ sku: "", quantity: "1", price: "" }]);
  const [discount, setDiscount] = useState("");
  const [validUntil, setValidUntil] = useState("");
  const [notes, setNotes] = useState("");
  const customers = useQuery({
    queryKey: ["customers-search", search],
    queryFn: () => listCustomers({ q: search }),
    enabled: search.trim().length >= 2 && !customer,
  });
  const create = useMutation({
    mutationFn: () =>
      createQuote({
        ...(customer ? { customerId: customer.id } : {}),
        ...(leadId ? { leadId } : {}),
        lines: lines
          .filter((l) => l.sku.trim())
          .map((l) => ({
            sku: l.sku.trim(),
            quantity: Number(l.quantity),
            ...(l.price ? { unitPriceMinor: toMinor(l.price) } : {}),
          })),
        ...(discount ? { discountMinor: toMinor(discount) } : {}),
        ...(validUntil ? { validUntil } : {}),
        ...(notes ? { notes } : {}),
      }),
    onSuccess: (q) => {
      showToast("success", t("q.created", { number: q.quoteNumber }));
      onCreated();
    },
    onError: (e) => showToast("error", problemMessage(e, t("q.error"))),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={t("q.new")}
      footer={
        <>
          <Button variant="outlined" onClick={onClose}>{t("q.cancel")}</Button>
          <Button loading={create.isPending} onClick={() => create.mutate()}>{t("q.saveDraft")}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {customer ? (
          <div className="flex items-center justify-between rounded bg-ink-100 px-3 py-2 text-body2">
            <span>{customer.label}</span>
            <button type="button" className="text-primary underline" onClick={() => setCustomer(null)}>{t("q.change")}</button>
          </div>
        ) : (
          <div>
            <Input label={t("q.customer")} placeholder={t("q.customerHint")} value={search} onChange={(e) => setSearch(e.target.value)} />
            <ul className="mt-1 max-h-40 overflow-y-auto">
              {(customers.data?.customers ?? []).slice(0, 8).map((c) => (
                <li key={c.id}>
                  <button type="button" className="w-full rounded px-2 py-1 text-start text-body2 hover:bg-ink-100"
                    onClick={() => setCustomer({ id: c.id, label: `${c.fullName ?? ""} ${c.phone}`.trim() })}>
                    {c.fullName ?? "—"} <span dir="ltr" className="text-ink-500">{c.phone}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="space-y-2">
          <div className="text-body2 font-semibold">{t("q.items")}</div>
          {lines.map((l, i) => (
            <div key={i} className="grid grid-cols-[2fr_1fr_1fr] gap-2">
              <Input label="SKU" hideLabel placeholder="SKU" dir="ltr" value={l.sku}
                onChange={(e) => setLines((s) => s.map((x, j) => (j === i ? { ...x, sku: e.target.value } : x)))} />
              <Input label={t("q.qty")} hideLabel placeholder={t("q.qty")} type="number" min={1} value={l.quantity}
                onChange={(e) => setLines((s) => s.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} />
              <Input label={t("q.price")} hideLabel placeholder={t("q.pricePlaceholder")} inputMode="decimal" value={l.price}
                onChange={(e) => setLines((s) => s.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))} />
            </div>
          ))}
          <Button size="sm" variant="text" onClick={() => setLines((s) => [...s, { sku: "", quantity: "1", price: "" }])}>{t("q.addItem")}</Button>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Input label={t("q.discount")} inputMode="decimal" placeholder="0.00" value={discount} onChange={(e) => setDiscount(e.target.value)} />
          <Input label={t("q.validUntil")} type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
        </div>
        <Input label={t("q.notes")} value={notes} onChange={(e) => setNotes(e.target.value)} />
        <p className="text-caption text-ink-500">{t("q.approvalNote")}</p>
      </div>
    </Modal>
  );
}

function AcceptQuote({ quote, onClose, onDone }: { quote: Quote; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const { showToast } = useToast();
  const [line1, setLine1] = useState("");
  const [governorate, setGovernorate] = useState("");
  const [city, setCity] = useState("");
  const [payment, setPayment] = useState<"cod" | "prepaid">("cod");
  const accept = useMutation({
    mutationFn: () => acceptQuote(quote.id, { address: { line1, governorate, ...(city ? { city } : {}) }, payment }),
    onSuccess: () => {
      onDone();
      onClose();
      showToast("success", t("q.accepted"));
    },
    onError: (e) => showToast("error", problemMessage(e, t("q.error"))),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t("q.acceptTitle", { number: quote.quoteNumber })}
      footer={
        <>
          <Button variant="outlined" onClick={onClose}>{t("q.cancel")}</Button>
          <Button loading={accept.isPending} disabled={!line1 || !governorate} onClick={() => accept.mutate()}>{t("q.createOrder")}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Input label={t("q.address")} value={line1} onChange={(e) => setLine1(e.target.value)} />
        <div className="grid grid-cols-2 gap-2">
          <Input label={t("q.governorate")} value={governorate} onChange={(e) => setGovernorate(e.target.value)} />
          <Input label={t("q.city")} value={city} onChange={(e) => setCity(e.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-body2">
          <input type="checkbox" checked={payment === "prepaid"} onChange={(e) => setPayment(e.target.checked ? "prepaid" : "cod")} />
          {t("q.prepaid")}
        </label>
      </div>
    </Modal>
  );
}
