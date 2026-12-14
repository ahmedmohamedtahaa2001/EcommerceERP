import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { Button, Input, Modal, Select, Tag, useToast, type TagTone } from "../../components/ui";
import { problemMessage } from "../../lib/api/problem-message";
import {
  PRIORITIES,
  createManufacturingOrder,
  getProductEngineering,
  listEngineeringProducts,
  type JobStatus,
  type MoStatus,
  type Priority,
} from "../../lib/api/manufacturing";
import { useSession } from "../../lib/auth/store";
import { formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";

/** Whether the signed-in person holds a permission (the API checks again). */
export function useCan(permission: string): boolean {
  const { session } = useSession();
  return session?.user.permissions?.includes(permission) ?? false;
}

const MO_TONES: Record<MoStatus, TagTone> = {
  draft: "neutral",
  released: "info",
  in_progress: "primary",
  on_hold: "warning",
  completed: "success",
  cancelled: "alert",
};

export function MoStatusTag({ status, late }: { status: MoStatus; late?: boolean }) {
  const t = useT();
  return (
    <span className="inline-flex items-center gap-1">
      <Tag tone={MO_TONES[status]}>{t(`mfg.moStatus.${status}`)}</Tag>
      {late ? <Tag tone="warning">{t("mfg.late")}</Tag> : null}
    </span>
  );
}

const JOB_TONES: Record<JobStatus, TagTone> = {
  waiting: "neutral",
  ready: "info",
  in_progress: "primary",
  paused: "warning",
  completed: "success",
  skipped: "secondary",
  cancelled: "alert",
};

export function JobStatusTag({ status }: { status: JobStatus }) {
  const t = useT();
  return <Tag tone={JOB_TONES[status]}>{t(`mfg.jobStatus.${status}`)}</Tag>;
}

export function PriorityTag({ priority }: { priority: Priority }) {
  const t = useT();
  if (priority === "normal") return null;
  return <Tag tone={priority === "urgent" ? "alert" : priority === "high" ? "warning" : "neutral"}>{t(`mfg.priority.${priority}`)}</Tag>;
}

/** A positive whole number from a text box, or 0. */
export function wholeNumber(text: string): number {
  const n = Number(text);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * New manufacturing order: a product, then pieces per variant. Open demand
 * for each variant is allocated by the API, oldest due date first.
 */
export function NewOrderModal({
  open,
  onClose,
  initialProductId,
  initialQty,
}: {
  open: boolean;
  onClose: () => void;
  initialProductId?: string;
  /** Suggested pieces per variant id (from the planning board). */
  initialQty?: Record<string, number>;
}) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [search, setSearch] = useState("");
  const [productId, setProductId] = useState(initialProductId ?? "");
  const [qty, setQty] = useState<Record<string, string>>(
    Object.fromEntries(Object.entries(initialQty ?? {}).map(([k, v]) => [k, String(v)])),
  );
  const [priority, setPriority] = useState<Priority>("normal");
  const [plannedFinish, setPlannedFinish] = useState("");
  const products = useQuery({
    queryKey: ["mfg-products", search],
    queryFn: () => listEngineeringProducts(search),
    enabled: open && !initialProductId,
  });
  const product = useQuery({
    queryKey: ["mfg-product", productId],
    queryFn: () => getProductEngineering(productId),
    enabled: open && productId !== "",
  });
  const create = useMutation({
    mutationFn: () =>
      createManufacturingOrder({
        productId,
        priority,
        plannedStart: null,
        plannedFinish: plannedFinish || null,
        notes: null,
        lines: Object.entries(qty)
          .map(([variantId, v]) => ({ variantId, plannedQty: wholeNumber(v) }))
          .filter((l) => l.plannedQty > 0),
      }),
    onSuccess: (mo) => {
      void qc.invalidateQueries({ queryKey: ["mfg-orders"] });
      void qc.invalidateQueries({ queryKey: ["mfg-planning"] });
      showToast("success", t("mfg.order.created", { number: mo.number }));
      onClose();
      navigate(`/manufacturing/orders/${mo.id}`);
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  const total = Object.values(qty).reduce((s, v) => s + wholeNumber(v), 0);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("mfg.order.new")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("mfg.cancel")}</Button>
          <Button disabled={!productId || total === 0 || create.isPending} onClick={() => create.mutate()}>
            {t("mfg.order.createDraft", { total: formatNumber(total) })}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {!initialProductId ? (
          <div className="space-y-2">
            <Input label={t("mfg.product.search")} value={search} onChange={(e) => setSearch(e.target.value)} />
            <Select
              label={t("mfg.product")}
              value={productId}
              onChange={(e) => {
                setProductId(e.target.value);
                setQty({});
              }}
              options={[
                { value: "", label: t("mfg.product.choose") },
                ...(products.data?.products ?? []).map((p) => ({
                  value: p.id,
                  label: `${p.name}${p.activeBomVersion && p.activeRoutingVersion ? "" : ` (${t("mfg.product.notReady")})`}`,
                })),
              ]}
            />
          </div>
        ) : (
          <p className="font-semibold">{product.data?.product.name}</p>
        )}
        {product.data ? (
          <div className="space-y-2">
            <p className="text-caption text-ink-600">{t("mfg.order.piecesPerVariant")}</p>
            {product.data.variants.map((v) => (
              <div key={v.id} className="flex items-center gap-3">
                <span className="w-48 truncate text-body-sm">
                  {v.title} <span className="font-mono text-caption text-ink-500">{v.sku}</span>
                </span>
                <Input
                  label={t("mfg.qty")}
                  type="number"
                  min={0}
                  inputMode="numeric"
                  className="w-28"
                  value={qty[v.id] ?? ""}
                  onChange={(e) => setQty({ ...qty, [v.id]: e.target.value })}
                />
              </div>
            ))}
          </div>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <Select
            label={t("mfg.priority")}
            value={priority}
            onChange={(e) => setPriority(e.target.value as Priority)}
            options={PRIORITIES.map((p) => ({ value: p, label: t(`mfg.priority.${p}`) }))}
          />
          <Input label={t("mfg.plannedFinish")} type="date" value={plannedFinish} onChange={(e) => setPlannedFinish(e.target.value)} />
        </div>
        <p className="text-caption text-ink-600">{t("mfg.order.allocationHint")}</p>
      </div>
    </Modal>
  );
}
