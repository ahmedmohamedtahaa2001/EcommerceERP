import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useT } from "../../lib/i18n";
import {
  listExceptions,
  assignException,
  resolveException,
  sendShopifyCancellation,
  setExceptionWaiting,
  WAITING_FOR,
  type WaitingFor,
  type OrderException,
  type ParcelOutcome,
} from "../../lib/api/orders";
import { useToast } from "../../components/ui/Toast";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  PageHeader,
  Select,
  Skeleton,
  Table,
  TD,
  TH,
  THead,
  TR,
  Tabs,
  Tag,
} from "../../components/ui";
import { formatMoney, formatRelative } from "../../lib/format";
import { useCan } from "../../lib/auth/use-can";
import { problemMessage } from "../../lib/api/problem-message";
import { WorkLockControl } from "../../components/work-lock/WorkLockControl";
import { useWorkLocks, type WorkLocks } from "../../lib/work-locks/useWorkLocks";
import { AssignDialog } from "./AssignDialog";
import { ResolveDialog } from "./ResolveDialog";

const SKELETON_ROWS = 6;
/** Problems about where a parcel is; the server asks for an outcome. */
const PARCEL_REASONS = new Set([
  "SHIPMENT_NOT_LINKED", "SHIPMENT_MATCH_CONFLICT", "SHIPMENT_BEFORE_CONFIRMATION", "DELIVERY_RESULT_CONFLICT", "FINAL_RESULT_UNKNOWN",
  "SHIPMENT_DUPLICATE", "SHIPMENT_OF_CANCELLED_ORDER", "SHIPMENT_LOST",
]);

function isOverdue(dueAt: string): boolean {
  return new Date(dueAt).getTime() < Date.now();
}

function reasonLabel(code: string, t: (key: string) => string): string {
  const key = `reason.${code}`;
  const label = t(key);
  return label === key ? code : label;
}

/** What an automation left for a person, and the run it came from. */
function FlowNote({ metadata }: { metadata: OrderException["metadata"] }) {
  const t = useT();
  const words = ["title", "said", "sku", "note"].map((key) => metadata?.[key]).filter((v): v is string => typeof v === "string" && v !== "");
  const runId = metadata?.runId;
  return (
    <span className="mt-1 block max-w-md break-words text-caption text-ink-600">
      <span dir="auto">{words.join(" · ")}</span>
      {typeof runId === "string" ? <Link to={`/automations/runs/${runId}`} className="block text-primary hover:underline">{typeof metadata?.flow === "string" && metadata.flow ? metadata.flow : t("exceptions.openRun")}</Link> : null}
    </span>
  );
}

const MONEY_REASONS = new Set(["PAID_AFTER_PARCEL", "PAID_MORE_THAN_TOTAL", "PARCEL_CASH_DIFFERS"]);

/** The figures behind a question about money; the page says what to do, SATURN changed nothing. */
function MoneyNote({ exception }: { exception: OrderException }) {
  const t = useT();
  const facts = exception.metadata ?? {};
  const currency = typeof facts.currency === "string" ? facts.currency : "EGP";
  const money = (key: string) => formatMoney(Number(facts[key] ?? 0), currency);
  return (
    <span className="mt-1 block max-w-md text-caption text-ink-600">
      {t(`exceptions.money.${exception.reasonCode}`, {
        total: money("totalMinor"), received: money("receivedMinor"), asked: money("askedMinor"), due: money("dueMinor"),
        surplus: money("surplusMinor"), tracking: String(facts.trackingNumber ?? ""),
      })}
    </span>
  );
}

function ExceptionRow({
  exception,
  locks,
  onAssign,
  onResolve,
  onWaiting,
  onSend,
}: {
  exception: OrderException;
  locks: WorkLocks;
  onAssign: (exception: OrderException) => void;
  onResolve: (exception: OrderException) => void;
  /** Absent: the person may only read. */
  /** Tells Shopify about a cancellation. Absent: the person may only read. */
  onSend?: ((exception: OrderException) => void) | undefined;
  onWaiting?: ((id: string, waitingFor: WaitingFor | null) => void) | undefined;
}) {
  const t = useT();
  const overdue = isOverdue(exception.dueAt);
  const duplicate = exception.reasonCode === "DUPLICATE_SUSPECTED";
  // Someone else is working on this problem: its actions wait for them.
  const blocked = locks.lockedByOther(exception.id) !== undefined;

  return (
    <TR>
      <TD>
        <div className="flex flex-col gap-1">
          <Link
            to={`/orders/${encodeURIComponent(exception.orderId)}`}
            className="font-mono text-body2 font-semibold text-primary hover:underline"
          >
            {exception.orderNumber ?? exception.orderId}
          </Link>
          {duplicate ? (
            <Tag tone="secondary">{t("exceptions.duplicateTag")}</Tag>
          ) : null}
        </div>
      </TD>
      <TD>
        <Tag tone={duplicate ? "secondary" : "warning"}>
          {reasonLabel(exception.reasonCode, t)}
        </Tag>
        {exception.reasonCode === "PACKING_PROBLEM" ? (
          <span className="mt-1 block text-caption text-ink-600">
            {[t(`warehouse.cannot.${String(exception.metadata?.reason)}`), exception.metadata?.note].filter(Boolean).join(" · ")}
          </span>
        ) : null}
        {exception.reasonCode === "SHOPIFY_ORDER_GONE" ? <span className="mt-1 block max-w-md text-caption text-ink-600">{t("exceptions.shopify.gone")}</span> : null}
        {exception.reasonCode === "SHOPIFY_STILL_OPEN" ? (
          <span className="mt-1 block max-w-md text-caption text-ink-600">{t(exception.metadata?.shopifyStatus === "open" ? "exceptions.shopify.hint" : "exceptions.shopify.shipped")}</span>
        ) : null}
        {MONEY_REASONS.has(exception.reasonCode) ? <MoneyNote exception={exception} /> : null}
        {exception.reasonCode.startsWith("FLOW_") ? <FlowNote metadata={exception.metadata} /> : null}
      </TD>
      <TD>
        {exception.ownerId ? (
          <span className="text-body2 text-ink-800">{exception.ownerName ?? exception.ownerId}</span>
        ) : (
          <span className="text-ink-500">{t("exceptions.noOwner")}</span>
        )}
      </TD>
      <TD>
        {exception.status === "open" && onWaiting ? (
          <Select
            label={t("exceptions.waiting.label")}
            hideLabel
            value={exception.waitingFor ?? ""}
            disabled={blocked}
            onChange={(e) => onWaiting(exception.id, (e.target.value || null) as WaitingFor | null)}
            options={[{ value: "", label: t("exceptions.waiting.none") }, ...WAITING_FOR.map((w) => ({ value: w, label: t(`exceptions.waiting.${w}`) }))]}
          />
        ) : exception.waitingFor ? (
          <Tag tone="info">{t(`exceptions.waiting.${exception.waitingFor}`)}</Tag>
        ) : (
          <span className="text-ink-500">—</span>
        )}
        {exception.waitingFor && exception.waitingSince ? (
          <span className="mt-1 block text-caption text-ink-600">{formatRelative(exception.waitingSince)}</span>
        ) : null}
      </TD>
      <TD>
        <div
          className={`flex items-center gap-1.5 text-caption ${
            overdue ? "font-semibold text-warning-dark" : "text-ink-500"
          }`}
        >
          {overdue ? (
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="10" />
              <path d="M12 6v6l4 2" />
            </svg>
          ) : null}
          <time dateTime={exception.dueAt}>
            {formatRelative(exception.dueAt)}
          </time>
          {overdue ? (
            <Tag tone="warning" className="ms-1">
              {t("exceptions.overdue")}
            </Tag>
          ) : null}
        </div>
      </TD>
      <TD>
        {exception.status === "open" ? (
          <div className="flex flex-wrap items-center gap-2">
            <WorkLockControl locks={locks} id={exception.id} />
            <Button
              variant="outlined"
              size="sm"
              disabled={blocked}
              onClick={() => onAssign(exception)}
            >
              {t("action.assign")}
            </Button>
            {exception.reasonCode === "SHOPIFY_STILL_OPEN" && onSend && exception.metadata?.shopifyStatus === "open" ? (
              <Button size="sm" disabled={blocked} onClick={() => onSend(exception)}>{t("exceptions.shopify.send")}</Button>
            ) : null}
            {exception.reasonCode === "SHIPMENT_CREATE_UNCLEAR" ? (
              // Closed only by finding the parcel or deciding there is none.
              <Link className="text-body2 font-medium text-primary hover:underline" to="/shipping">{t("exceptions.decideOnToShip")}</Link>
            ) : (
              <Button variant="outlined" size="sm" disabled={blocked} onClick={() => onResolve(exception)}>
                {t("action.resolve")}
              </Button>
            )}
          </div>
        ) : (
          <span className="text-caption text-ink-600">
            {exception.resolution ?? "—"}
          </span>
        )}
      </TD>
    </TR>
  );
}

export function ExceptionsPage() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState("open");
  const [waiting, setWaiting] = useState("");
  const canWrite = useCan("orders:write");
  const locks = useWorkLocks("exception");
  const [assignTarget, setAssignTarget] = useState<OrderException | null>(null);
  const [resolveTarget, setResolveTarget] = useState<OrderException | null>(
    null,
  );

  const query = useQuery({
    queryKey: ["exceptions", tab, waiting],
    queryFn: () => listExceptions({ status: tab, ...(waiting ? { waitingFor: waiting } : {}) }),
  });

  const invalidate = (): void => {
    void queryClient.invalidateQueries({ queryKey: ["exceptions"] });
  };

  const assignMutation = useMutation({
    mutationFn: ({ id, ownerId }: { id: string; ownerId: string }) =>
      assignException(id, ownerId),
    onSuccess: (exception) => {
      invalidate();
      setAssignTarget(null);
      toast.showToast(
        "success",
        t("exceptions.toast.assigned", { owner: exception.ownerId ?? "" }),
      );
    },
    onError: (e) => toast.showToast("error", problemMessage(e, t("exceptions.toast.failed"))),
  });

  const waitingMutation = useMutation({
    mutationFn: ({ id, waitingFor }: { id: string; waitingFor: WaitingFor | null }) => setExceptionWaiting(id, waitingFor),
    onSuccess: () => {
      invalidate();
      toast.showToast("success", t("exceptions.waiting.saved"));
    },
    onError: (e) => toast.showToast("error", problemMessage(e, t("exceptions.toast.failed"))),
  });

  const resolveMutation = useMutation({
    mutationFn: ({ id, resolution, outcome }: { id: string; resolution: string; outcome?: ParcelOutcome | undefined }) =>
      resolveException(id, resolution, outcome),
    onSuccess: () => {
      invalidate();
      setResolveTarget(null);
      toast.showToast("success", t("exceptions.toast.resolved"));
    },
    onError: (e) => toast.showToast("error", problemMessage(e, t("exceptions.toast.failed"))),
  });

  const [sending, setSending] = useState<OrderException | null>(null);
  const send = useMutation({
    mutationFn: (orderId: string) => sendShopifyCancellation(orderId),
    onSuccess: () => toast.showToast("success", t("exceptions.shopify.sent")),
    onError: (e) => toast.showToast("error", problemMessage(e, t("exceptions.toast.failed"))),
    onSettled: () => { setSending(null); invalidate(); },
  });

  const rows = query.data?.exceptions ?? [];

  return (
    <div className="flex flex-col gap-4">
      <ConfirmDialog open={sending !== null} onClose={() => setSending(null)} loading={send.isPending} title={t("exceptions.shopify.title", { order: sending?.orderNumber ?? "" })} body={t("exceptions.shopify.body")} confirmLabel={t("exceptions.shopify.send")} onConfirm={() => { if (sending) send.mutate(sending.orderId); }} />
      <PageHeader
        title={t("exceptions.title")}
        description={t("exceptions.description")}
      />

      <Tabs
        items={[
          { id: "open", label: t("exceptions.tab.open") },
          { id: "resolved", label: t("exceptions.tab.resolved") },
        ]}
        value={tab}
        onChange={setTab}
      >
        <div className="mb-3 max-w-xs">
          <Select
            label={t("exceptions.waiting.label")}
            value={waiting}
            onChange={(e) => setWaiting(e.target.value)}
            options={[
              { value: "", label: t("exceptions.waiting.all") },
              ...WAITING_FOR.map((w) => ({ value: w, label: t(`exceptions.waiting.${w}`) })),
              { value: "none", label: t("exceptions.waiting.none") },
            ]}
          />
        </div>
        {query.isLoading ? (
          <div
            role="status"
            aria-busy="true"
            className="rounded-lg bg-surface shadow-sm"
          >
            <Table ariaLabel={t("exceptions.title")}>
              <THead>
                <tr>
                  <TH>{t("exceptions.columns.order")}</TH>
                  <TH>{t("exceptions.columns.reason")}</TH>
                  <TH>{t("exceptions.columns.owner")}</TH>
                  <TH>{t("exceptions.waiting.label")}</TH>
                  <TH>{t("exceptions.columns.due")}</TH>
                  <TH>{t("exceptions.columns.actions")}</TH>
                </tr>
              </THead>
              <tbody>
                {Array.from({ length: SKELETON_ROWS }, (_, index) => (
                  <tr key={index} className="border-b border-ink-200">
                    {Array.from({ length: 6 }, (_, cell) => (
                      <TD key={cell}>
                        <Skeleton className="h-4 w-full min-w-16" />
                      </TD>
                    ))}
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        ) : query.isError ? (
          <ErrorState
            error={query.error}
            onRetry={() => void query.refetch()}
          />
        ) : rows.length === 0 ? (
          <EmptyState
            title={
              waiting ? t("exceptions.waiting.empty") : tab === "open"
                ? t("exceptions.empty.open.title")
                : t("exceptions.empty.resolved.title")
            }
            description={
              waiting ? t("exceptions.waiting.emptyHint") : tab === "open"
                ? t("exceptions.empty.open.hint")
                : t("exceptions.empty.resolved.hint")
            }
          />
        ) : (
          <div className="rounded-lg bg-surface shadow-sm">
            <Table ariaLabel={t("exceptions.title")}>
              <THead>
                <tr>
                  <TH>{t("exceptions.columns.order")}</TH>
                  <TH>{t("exceptions.columns.reason")}</TH>
                  <TH>{t("exceptions.columns.owner")}</TH>
                  <TH>{t("exceptions.waiting.label")}</TH>
                  <TH>{t("exceptions.columns.due")}</TH>
                  <TH>{t("exceptions.columns.actions")}</TH>
                </tr>
              </THead>
              <tbody>
                {rows.map((exception) => (
                  <ExceptionRow
                    key={exception.id}
                    exception={exception}
                    locks={locks}
                    onAssign={setAssignTarget}
                    onResolve={setResolveTarget}
                    onSend={canWrite ? setSending : undefined}
                    onWaiting={canWrite ? (id, waitingFor) => waitingMutation.mutate({ id, waitingFor }) : undefined}
                  />
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Tabs>

      <AssignDialog
        open={assignTarget !== null}
        onClose={() => setAssignTarget(null)}
        onAssign={(ownerId) =>
          assignTarget !== null &&
          assignMutation.mutate({ id: assignTarget.id, ownerId })
        }
        assigning={assignMutation.isPending}
      />
      <ResolveDialog
        open={resolveTarget !== null}
        onClose={() => setResolveTarget(null)}
        parcel={resolveTarget !== null && PARCEL_REASONS.has(resolveTarget.reasonCode)}
        conflict={resolveTarget?.reasonCode === "SHIPMENT_MATCH_CONFLICT"}
        onResolve={(resolution, outcome) =>
          resolveTarget !== null &&
          resolveMutation.mutate({ id: resolveTarget.id, resolution, outcome })
        }
        resolving={resolveMutation.isPending}
      />
    </div>
  );
}
