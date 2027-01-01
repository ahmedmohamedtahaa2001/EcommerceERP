import { useApprovedPolicy } from "../../lib/auth/use-can";
import { CancellationCard } from "./CancellationCard";
import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useT } from "../../lib/i18n";
import { ApiError } from "../../lib/api/client";
import { problemMessage } from "../../lib/api/problem-message";
import {
  getOrder,
  getOrderRelated,
  mayDo,
  listOrderEvents,
  transitionOrder,
  validateOrder,
  type OrderValidationResult,
} from "../../lib/api/orders";
import { useToast } from "../../components/ui/Toast";
import {
  Breadcrumbs,
  Button,
  Card,
  ConfirmDialog,
  ErrorState,
  Input,
  PageHeader,
  Skeleton,
  StatusPill,
  Tag,
  Timeline,
} from "../../components/ui";
import { formatDate, formatDayAndTime, formatMoney, formatRelative } from "../../lib/format";
import { Link } from "react-router-dom";
import { OrderProgress, reachedSteps } from "./OrderProgress";
import { timelineEntries } from "./order-timeline";
import { CancelReasonSelect } from "../../components/cancel-reason/CancelReasonSelect";
import type { CancelReason } from "../../lib/call-queue";
import { OrderTagsRow } from "./OrderTags";
import { OrderDetailsCard } from "./OrderDetailsCard";
import { receiveRefused } from "../../lib/api/returns";
import { useCan } from "../../lib/auth/use-can";
import { OrderShippingCard } from "./OrderShippingCard";
import { OrderNoteForm } from "./OrderNoteForm";
import { OrderProblemsCard } from "./OrderProblemsCard";
import { OrderRelatedCard } from "./OrderRelatedCard";
import { OrderStoreCard } from "./OrderStoreCard";
import { FINAL_MOVES } from "./order-lines";
import { OrderFlowsCard } from "../automations/flows/OrderFlowsCard";
import { OrderWarehouseCard } from "./OrderWarehouseCard";
import { OrderProfitCard } from "../finance/ProfitWidgets";
import { useSession } from "../../lib/auth/store";
import { NewTicket } from "../support/SupportPage";
import { OpenChatButton } from "../inbox/OpenChatButton";
import { ValidateOrderDialog } from "./ValidateOrderDialog";
import { StartReturnDialog } from "./StartReturnDialog";

export function OrderDetailPage() {
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { orderId } = useParams<{ orderId: string }>();
  const id = orderId ?? "";

  const [validateOpen, setValidateOpen] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [ticketOpen, setTicketOpen] = useState(false);
  const permissions = useSession().session?.user.permissions ?? [];
  const canSeeProfit = permissions.includes("finance:read");
  const canWrite = permissions.includes("orders:write");
  const [moving, setMoving] = useState<string | null>(null);
  const [cancelNote, setCancelNote] = useState("");
  const [cancelReason, setCancelReason] = useState<CancelReason | "">("");
  const [validationResult, setValidationResult] =
    useState<OrderValidationResult | null>(null);

  const orderQuery = useQuery({
    queryKey: ["order", id],
    queryFn: () => getOrder(id),
    enabled: id !== "",
    retry: (failureCount, error) =>
      error instanceof ApiError && error.status === 404
        ? false
        : failureCount < 2,
  });

  const eventsQuery = useQuery({
    queryKey: ["order-events", id],
    queryFn: () => listOrderEvents(id),
    enabled: id !== "",
  });

  const relatedQuery = useQuery({ queryKey: ["order-related", id], queryFn: () => getOrderRelated(id), enabled: orderQuery.isSuccess });
  const related = relatedQuery.data;

  const approvedPolicy = useApprovedPolicy();
  const transitionMutation = useMutation({
    mutationFn: (input: { to: string; note?: string; cancelReason?: CancelReason }) =>
      transitionOrder(id, { ...input, ...(orderQuery.data ? { expectedFrom: orderQuery.data.order.status } : {}) }),
    onSuccess: (result) => {
      setMoving(null);
      setCancelOpen(false);
      setCancelNote("");
      setCancelReason("");
      void queryClient.invalidateQueries({ queryKey: ["order", id] });
      void queryClient.invalidateQueries({ queryKey: ["order-events", id] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      for (const key of ["cancellations", "order-related", "order-sync"]) void queryClient.invalidateQueries({ queryKey: [key, id] });
      if (result.cancellation && result.cancellation.status !== "done") {
        toast.showToast("warning", t(`cancel.saved.${result.cancellation.status}`));
        return;
      }
      toast.showToast(
        "success",
        t("orders.toast.moved", { status: t(`orderStatus.${result.to}`) }),
      );
    },
    onError: (error) => {
      setMoving(null);
      // Somebody moved it first: show where it is now.
      if (error instanceof ApiError && error.status === 409) void queryClient.invalidateQueries({ queryKey: ["order", id] });
      toast.showToast("error", problemMessage(error, t("state.error")));
    },
  });

  const validateMutation = useMutation({
    mutationFn: (locationId: string) => validateOrder(id, locationId),
    onSuccess: (result) => {
      setValidationResult(result);
      void queryClient.invalidateQueries({ queryKey: ["order", id] });
      void queryClient.invalidateQueries({ queryKey: ["order-events", id] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      void queryClient.invalidateQueries({ queryKey: ["exceptions"] });
      void queryClient.invalidateQueries({ queryKey: ["order-related", id] });
      const orderNumber = orderQuery.data?.order.orderNumber ?? id;
      if (result.status === "validated") {
        // Success needs no further reading; on hold keeps the dialog open to show why.
        setValidateOpen(false);
        toast.showToast(
          "success",
          t("orders.toast.validated", { orderNumber }),
        );
      } else {
        toast.showToast("warning", t("orders.toast.onHold", { orderNumber }));
      }
    },
    onError: (error) => {
      toast.showToast("error", problemMessage(error, t("state.error")));
    },
  });

  const canStock = useCan("inventory:write");
  const refused = useMutation({
    mutationFn: () => receiveRefused(id),
    onSuccess: () => {
      toast.showToast("success", t("returns.refusedDone"));
      void queryClient.invalidateQueries({ queryKey: ["returns"] });
      void navigate("/returns");
    },
    onError: (error) => toast.showToast("error", problemMessage(error, t("returns.actionFailed"))),
  });

  const isNotFound =
    orderQuery.error instanceof ApiError && orderQuery.error.status === 404;

  if (isNotFound) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader title={t("orders.detail.notFound.title")} />
        <Card className="p-6">
          <p className="text-body2 text-ink-700">
            {t("orders.detail.notFound.hint")}
          </p>
          <Button
            className="mt-4"
            variant="outlined"
            onClick={() => void navigate("/orders")}
          >
            {t("orders.detail.backToOrders")}
          </Button>
        </Card>
      </div>
    );
  }

  const detail = orderQuery.data;

  return (
    <div className="flex flex-col gap-4">
      <Breadcrumbs
        items={[
          { label: t("nav.orders"), to: "/orders" },
          { label: detail ? detail.order.orderNumber : "…" },
        ]}
      />
      <PageHeader
        title={detail ? detail.order.orderNumber : t("state.loading")}
        meta={
          detail ? (
            <>
              <StatusPill kind={{ type: "order", status: detail.order.status }} />
              <time dateTime={detail.order.createdAt} title={formatRelative(detail.order.createdAt)}>
                {t("orders.detail.placed", { when: t("orders.placedAt", formatDayAndTime(detail.order.createdAt)) })}
              </time>
              <span aria-hidden="true">·</span>
              <span>{t(`orders.channel.${detail.order.channel}`)}</span>
              {detail.order.sourceOrderName && detail.order.sourceOrderName !== detail.order.orderNumber ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono" dir="ltr">
                    {t("orders.shopifyNumber", { name: detail.order.sourceOrderName })}
                  </span>
                </>
              ) : null}
              <span aria-hidden="true">·</span>
              <span className="font-semibold text-ink-900" dir="ltr">
                {formatMoney(
                  // What the customer pays; the items alone leave out the discount and shipping.
                  detail.order.amounts?.totalMinor ??
                    detail.lines.reduce((sum, line) => sum + line.unitPriceMinor * line.quantity, 0),
                  detail.order.currency,
                )}
              </span>
              <span aria-hidden="true">·</span>
              {detail.customer.phone ? (
                <Link to={`/customers/${detail.customer.id}`} className="font-semibold text-primary hover:underline">
                  {detail.customer.fullName ?? detail.customer.phone}
                </Link>
              ) : (
                // Phone is empty only when this person may not see customers.
                <span>{t("orders.detail.customerHidden")}</span>
              )}
            </>
          ) : undefined
        }
        actions={
          detail ? (
            <div className="flex flex-wrap items-center gap-2">
              {canStock && (detail.order.status === "returned_to_sender" ||
                (detail.order.status === "closed" && (eventsQuery.data?.events ?? []).some((e) => e.toStatus === "returned_to_sender"))) ? (
                <Button variant="outlined" loading={refused.isPending} onClick={() => refused.mutate()}>
                  {t("returns.refusedAction")}
                </Button>
              ) : null}
              {mayDo(detail, "start_return") ? (
                <Button variant="outlined" onClick={() => setReturnOpen(true)}>
                  {t("returns.startAction")}
                </Button>
              ) : null}
              {mayDo(detail, "validate") ? (
                <Button
                  onClick={() => {
                    setValidationResult(null);
                    setValidateOpen(true);
                  }}
                >
                  {t("action.validate")}
                </Button>
              ) : null}
              {(detail.actions ?? [])
                // A label exists only once the courier shipment is linked
                // (Shipping panel below), which moves the order itself.
                .flatMap((a) => (a.action === "move" && a.allowed && a.to && a.to !== "label_created" ? [a.to] : []))
                .map((to) => (
                  <Button
                    key={to}
                    variant="outlined"
                    loading={transitionMutation.isPending && transitionMutation.variables?.to === to}
                    // One status move at a time: a second click can't race the first.
                    disabled={transitionMutation.isPending}
                    onClick={() => (FINAL_MOVES.has(to) ? setMoving(to) : transitionMutation.mutate({ to }))}
                  >
                    {t(`orders.moveTo.${to}`)}
                  </Button>
                ))}
              {mayDo(detail, "cancel") ? (
                <Button variant="ghost" onClick={() => setCancelOpen(true)}>
                  {t("orders.moveTo.cancelled")}
                </Button>
              ) : null}
              {orderId ? <OpenChatButton by={{ orderId }} /> : null}
              <Button variant="outlined" onClick={() => setTicketOpen(true)}>
                {t("cs.openTicket")}
              </Button>
            </div>
          ) : null
        }
      />

      {detail ? <OrderTagsRow orderId={id} /> : null}
      {detail && approvedPolicy ? <CancellationCard orderId={id} /> : null}
      {detail ? <OrderProblemsCard detail={detail} problems={related?.problems ?? []} /> : null}
      {detail?.actions?.some((a) => a.reason === "cancel_waiting") ? <p role="status" className="text-body2 text-ink-700">{t("orders.actions.cancelWaiting")}</p> : null}

      {detail ? (
        <OrderProgress
          status={detail.order.status}
          {...(eventsQuery.data
            ? { visited: reachedSteps(eventsQuery.data.events) }
            : {})}
        />
      ) : null}

      {orderQuery.isLoading ? (
        <div
          role="status"
          aria-busy="true"
          className="grid grid-cols-1 gap-4 lg:grid-cols-3"
        >
          <Skeleton className="h-64 lg:col-span-2" />
          <Skeleton className="h-64" />
        </div>
      ) : orderQuery.isError ? (
        <ErrorState
          error={orderQuery.error}
          onRetry={() => void orderQuery.refetch()}
        />
      ) : detail ? (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
          <div className="flex flex-col gap-4 lg:col-span-2">
            <OrderDetailsCard detail={detail} />
            {canSeeProfit ? <OrderProfitCard orderId={id} /> : null}
            <OrderWarehouseCard orderId={id} />
            <OrderShippingCard
              orderId={id}
              cancelled={detail.order.status === "cancelled"}
              sent={["label_created", "shipped", "out_for_delivery"].includes(detail.order.status)}
            />
            {relatedQuery.isError ? (
              <Card className="p-6"><ErrorState error={relatedQuery.error} onRetry={() => void relatedQuery.refetch()} /></Card>
            ) : related ? <OrderRelatedCard related={related} customerId={detail.order.customerId} /> : relatedQuery.isLoading ? <Skeleton className="h-32" /> : null}
            {detail.order.channel === "shopify" ? <OrderStoreCard orderId={id} /> : null}
            <OrderFlowsCard orderId={id} cancelled={detail.order.status === "cancelled"} />
          </div>
          <Card className="p-6 lg:sticky lg:top-20">
            <h2 className="text-subtitle2 font-semibold text-ink-900">
              {t("orders.detail.timeline.title")}
            </h2>
            {canWrite ? <OrderNoteForm orderId={id} /> : null}
            {eventsQuery.isError ? <ErrorState error={eventsQuery.error} onRetry={() => void eventsQuery.refetch()} /> : null}
            <div className="mt-4">
              <Timeline
                items={timelineEntries(eventsQuery.data?.events ?? [], t).map((entry) => ({
                  id: entry.id,
                  title: entry.title,
                  timestamp: formatDate(entry.at),
                  meta: <Tag tone="neutral">{entry.by}</Tag>,
                  note:
                    [
                      entry.note,
                      entry.passedThrough.length > 0
                        ? t("orders.timeline.passedThrough", { steps: entry.passedThrough.join(", ") })
                        : null,
                    ]
                      .filter((line): line is string => line !== null)
                      .join(" · ") || null,
                }))}
              />
            </div>
          </Card>
        </div>
      ) : null}

      <ConfirmDialog
        open={moving !== null}
        onClose={() => setMoving(null)}
        loading={transitionMutation.isPending}
        title={moving ? t(`orders.moveTo.${moving}`) : ""}
        body={<>
          <p>{t("orders.move.final", { status: moving ? t(`orderStatus.${moving}`) : "" })}</p>
          {moving === "delivered" ? <p>{t("orders.move.noCash")}</p> : moving === "returned_to_sender" ? <p>{t("orders.move.noStock")}</p> : moving === "shipped" ? <p>{t("orders.move.stockLeaves")}</p> : null}
        </>}
        confirmLabel={moving ? t(`orders.moveTo.${moving}`) : ""}
        onConfirm={() => { if (moving) transitionMutation.mutate({ to: moving }); }}
      />
      <ConfirmDialog
        open={cancelOpen}
        onClose={() => {
          // A dismissed cancel starts empty next time.
          setCancelOpen(false);
          setCancelNote("");
          setCancelReason("");
        }}
        confirmDisabled={cancelReason === "" || (cancelReason === "other" && cancelNote.trim() === "")}
        onConfirm={() =>
          transitionMutation.mutate({
            to: "cancelled",
            ...(cancelReason ? { cancelReason } : {}),
            ...(cancelNote.trim() ? { note: cancelNote.trim() } : {}),
          })
        }
        title={t("orders.cancel.title")}
        body={
          <div className="flex flex-col gap-3">
            <p>{t("orders.cancel.body")}</p>
            {approvedPolicy ? <p>{t("cancel.how")}</p> : null}
            <CancelReasonSelect value={cancelReason} onChange={setCancelReason} />
            <Input
              label={t(cancelReason === "other" ? "call.note.other" : "call.note")}
              value={cancelNote}
              onChange={(event) => setCancelNote(event.target.value)}
            />
          </div>
        }
        confirmLabel={t("orders.moveTo.cancelled")}
        loading={transitionMutation.isPending}
      />
      {detail ? (
        <StartReturnDialog
          open={returnOpen}
          onClose={() => setReturnOpen(false)}
          orderId={id}
          lines={detail.lines}
        />
      ) : null}
      <ValidateOrderDialog
        open={validateOpen}
        onClose={() => setValidateOpen(false)}
        onValidate={(locationId) => validateMutation.mutate(locationId)}
        validating={validateMutation.isPending}
        result={validationResult}
      />
      {ticketOpen && detail ? (
        <NewTicket
          onClose={() => setTicketOpen(false)}
          prefill={{
            orderId: detail.order.id,
            orderNumber: detail.order.orderNumber,
            customerId: detail.order.customerId,
            customerName: detail.customer.fullName ?? detail.customer.phone,
          }}
        />
      ) : null}
    </div>
  );
}
