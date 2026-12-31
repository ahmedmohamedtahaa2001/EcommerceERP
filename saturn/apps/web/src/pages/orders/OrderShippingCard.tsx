import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  attachBostaTracking,
  getShipmentHistory,
  listOrderShipments,
  type Shipment,
} from "../../lib/api/bosta";
import { problemMessage } from "../../lib/api/problem-message";
import { useSession } from "../../lib/auth/store";
import { formatDate } from "../../lib/format";
import { useT } from "../../lib/i18n";
import {
  Button,
  Card,
  Input,
  Skeleton,
  Tag,
  Timeline,
  useToast,
} from "../../components/ui";
import { BostaCheck } from "../shipping/BostaCheck";
import { looksWrong, ParcelMismatchDialog } from "./ParcelMismatchDialog";

const DONE = new Set(["delivered"]);
const BAD = new Set([
  "delivery_exception",
  "returned_to_sender",
  "cancelled",
  "lost_claim_required",
]);

function ShipmentHistory({ shipment }: { shipment: Shipment }) {
  const t = useT();
  const history = useQuery({
    queryKey: ["shipment-history", shipment.id, shipment.updatedAt],
    queryFn: () => getShipmentHistory(shipment.id),
  });
  const tone = DONE.has(shipment.status)
    ? "success"
    : BAD.has(shipment.status)
      ? "alert"
      : "info";
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-ink-200 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col">
          <span className="text-caption text-ink-500">
            {shipment.carrier === "bosta" ? "Bosta" : shipment.carrier}
          </span>
          <span className="font-mono font-semibold text-ink-900" dir="ltr">
            {shipment.trackingNumber ?? "—"}
          </span>
        </div>
        <Tag tone={tone}>{t(`shipmentStatus.${shipment.status}`)}</Tag>
      </div>
      {history.isLoading ? (
        <Skeleton className="h-12 w-full" />
      ) : (
        <Timeline
          items={[...(history.data?.events ?? [])].reverse().map((event) => ({
            id: event.id,
            title: t(`shipmentStatus.${event.status}`),
            timestamp: formatDate(event.occurredAt),
            ...(event.description
              ? {
                  meta: (
                    <span className="text-caption text-ink-600" dir="ltr">
                      {event.description}
                    </span>
                  ),
                }
              : {}),
          }))}
        />
      )}
      {shipment.carrier === "bosta" && shipment.trackingNumber ? (
        <a
          href={`https://bosta.co/tracking-shipments?shipment-number=${encodeURIComponent(shipment.trackingNumber)}`}
          target="_blank"
          rel="noreferrer"
          className="text-caption text-primary hover:underline"
        >
          {t("bosta.openOnBosta")}
        </a>
      ) : null}
    </div>
  );
}

/** Deliveries for this order, and a way to attach a Bosta tracking number. */
export function OrderShippingCard({
  orderId,
  cancelled = false,
  sent = false,
}: {
  orderId: string;
  /** A cancelled order can't get a delivery, so the form is left out. */
  cancelled?: boolean;
  /** The order says it was shipped; a shipment must confirm it. */
  sent?: boolean;
}) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { session } = useSession();
  const canWrite = session?.user.permissions?.includes("orders:write") ?? false;
  const [trackingNumber, setTrackingNumber] = useState("");
  const shipments = useQuery({
    queryKey: ["order-shipments", orderId],
    queryFn: () => listOrderShipments(orderId),
  });
  const [doubt, setDoubt] = useState<{ number: string; error: unknown } | null>(null);
  const attach = useMutation({
    mutationFn: (v: { number: string; sure?: boolean }) => attachBostaTracking(orderId, v.number, v.sure),
    onSuccess: async () => {
      setDoubt(null);
      setTrackingNumber("");
      toast.showToast("success", t("bosta.attached"));
      await queryClient.invalidateQueries({
        queryKey: ["order-shipments", orderId],
      });
      await queryClient.invalidateQueries({ queryKey: ["order", orderId] });
      await queryClient.invalidateQueries({
        queryKey: ["order-events", orderId],
      });
    },
    onError: (error, { number }) => (looksWrong(error) ? setDoubt({ number, error }) : toast.showToast("error", problemMessage(error, t("bosta.attachFailed")))),
  });

  const list = shipments.data?.shipments ?? [];
  return (
    <Card className="flex flex-col gap-3 p-6">
      <h2 className="text-subtitle2 font-semibold text-ink-900">
        {t("bosta.shippingTitle")}
      </h2>
      {shipments.isLoading ? (
        <Skeleton className="h-16 w-full" />
      ) : shipments.isError && !shipments.data ? (
        <div role="alert" className="flex items-center justify-between gap-2 text-body2 text-alert">
          {t("link.loadFailed")}
          <Button size="sm" variant="outlined" onClick={() => void shipments.refetch()}>{t("action.retry")}</Button>
        </div>
      ) : list.length === 0 && sent ? (
        <div className="flex flex-col items-start gap-2 rounded-lg border-s-4 border-warning bg-warning-light/40 p-3">
          <p className="text-body2 font-semibold text-ink-900">{t("link.title")}</p>
          <p className="text-body2 text-ink-700">{t("link.body")}</p>
          <BostaCheck orderId={orderId} linking={attach.isPending} onLink={canWrite ? (number) => attach.mutate({ number }) : undefined} />
        </div>
      ) : list.length === 0 ? (
        <p className="text-body2 text-ink-600">{t("bosta.noShipments")}</p>
      ) : (
        list.map((shipment) => (
          <ShipmentHistory key={shipment.id} shipment={shipment} />
        ))
      )}
      {canWrite && !cancelled ? (
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            if (trackingNumber.trim() !== "") attach.mutate({ number: trackingNumber.trim() });
          }}
        >
          <Input
            label={t("bosta.trackingNumber")}
            value={trackingNumber}
            onChange={(event) => setTrackingNumber(event.target.value)}
            inputMode="numeric"
            dir="ltr"
            placeholder="5141234567"
          />
          <Button
            type="submit"
            variant="outlined"
            loading={attach.isPending}
            disabled={trackingNumber.trim() === ""}
          >
            {t("bosta.attach")}
          </Button>
        </form>
      ) : null}
      <ParcelMismatchDialog error={doubt?.error ?? null} busy={attach.isPending} onClose={() => setDoubt(null)} onLink={() => { if (doubt) attach.mutate({ number: doubt.number, sure: true }); }} />
    </Card>
  );
}
