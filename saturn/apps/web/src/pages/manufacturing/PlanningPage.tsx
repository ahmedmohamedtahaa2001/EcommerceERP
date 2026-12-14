import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  PageHeader,
  Select,
  Skeleton,
  Table,
  Tabs,
  TD,
  TH,
  THead,
  TR,
  Tag,
  useToast,
} from "../../components/ui";
import { problemMessage } from "../../lib/api/problem-message";
import {
  PRIORITIES,
  cancelDemand,
  createDemand,
  createDemandFromOrder,
  getPlanningBoard,
  getProductEngineering,
  listDemands,
  listEngineeringProducts,
  type PlanningRow,
  type Priority,
} from "../../lib/api/manufacturing";
import { formatDate, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { NewOrderModal, PriorityTag, useCan, wholeNumber } from "./shared";

/**
 * Planning: demand (made to order or to stock) against what is in stock and
 * already planned, per variant; from there, a manufacturing order.
 */
export function PlanningPage() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canPlan = useCan("manufacturing:write");
  const [tab, setTab] = useState<"board" | "demand">("board");
  const [adding, setAdding] = useState<"order" | "stock" | null>(null);
  const [making, setMaking] = useState<{ productId: string; qty: Record<string, number> } | null>(null);
  const board = useQuery({ queryKey: ["mfg-planning"], queryFn: getPlanningBoard, enabled: tab === "board" });
  const demands = useQuery({ queryKey: ["mfg-demands"], queryFn: () => listDemands("open"), enabled: tab === "demand" });
  const cancel = useMutation({
    mutationFn: cancelDemand,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["mfg-demands"] });
      void qc.invalidateQueries({ queryKey: ["mfg-planning"] });
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });

  const makeFor = (row: PlanningRow) => {
    const rows = (board.data?.rows ?? []).filter((r) => r.productId === row.productId && r.toMake > 0);
    setMaking({ productId: row.productId, qty: Object.fromEntries(rows.map((r) => [r.variantId, r.toMake])) });
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("mfg.planning.title")}
        description={t("mfg.planning.description")}
        actions={
          canPlan ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="outlined" onClick={() => setAdding("order")}>{t("mfg.demand.fromOrder")}</Button>
              <Button variant="outlined" onClick={() => setAdding("stock")}>{t("mfg.demand.forStock")}</Button>
            </div>
          ) : undefined
        }
      />
      <Tabs
        value={tab}
        onChange={(v) => setTab(v as typeof tab)}
        items={[
          { id: "board", label: t("mfg.planning.board") },
          { id: "demand", label: t("mfg.planning.demand") },
        ]}
      />
      {tab === "board" ? (
        board.isError ? (
          <ErrorState error={board.error} onRetry={() => void board.refetch()} />
        ) : board.isLoading ? (
          <Skeleton className="h-40" />
        ) : (board.data?.rows ?? []).length === 0 ? (
          <EmptyState title={t("mfg.planning.empty")} description={t("mfg.planning.emptyHint")} />
        ) : (
          <Card className="p-0">
            <Table ariaLabel={t("mfg.planning.board")}>
              <THead>
                <TR>
                  <TH>{t("mfg.variant")}</TH>
                  <TH>{t("mfg.col.openDemand")}</TH>
                  <TH>{t("mfg.col.inProduction")}</TH>
                  <TH>{t("mfg.col.inStock")}</TH>
                  <TH>{t("mfg.col.toMake")}</TH>
                  <TH>{t("mfg.col.earliestDue")}</TH>
                  <TH>{t("mfg.col.actions")}</TH>
                </TR>
              </THead>
              <tbody>
                {board.data!.rows.map((r) => (
                  <TR key={r.variantId}>
                    <TD>
                      <div className="font-semibold">{r.productName}</div>
                      <div className="text-caption text-ink-600">
                        {r.variantTitle} <span className="font-mono">{r.sku}</span>
                      </div>
                    </TD>
                    <TD>{formatNumber(r.openDemand)}</TD>
                    <TD>{formatNumber(r.allocated)}</TD>
                    <TD>{formatNumber(r.availableStock)}</TD>
                    <TD className="font-bold">{formatNumber(r.toMake)}</TD>
                    <TD>{r.earliestDue ? formatDate(r.earliestDue) : "—"}</TD>
                    <TD>
                      {!r.ready ? (
                        <Tag tone="warning">{t("mfg.product.notReady")}</Tag>
                      ) : canPlan && r.toMake > 0 ? (
                        <Button size="sm" onClick={() => makeFor(r)}>{t("mfg.planning.make")}</Button>
                      ) : null}
                    </TD>
                  </TR>
                ))}
              </tbody>
            </Table>
            <p className="px-4 pb-4 text-caption text-ink-600">{t("mfg.planning.formula")}</p>
          </Card>
        )
      ) : demands.isError ? (
        <ErrorState error={demands.error} onRetry={() => void demands.refetch()} />
      ) : demands.isLoading ? (
        <Skeleton className="h-40" />
      ) : (demands.data?.demands ?? []).length === 0 ? (
        <EmptyState title={t("mfg.demand.empty")} description={t("mfg.planning.emptyHint")} />
      ) : (
        <Card className="p-0">
          <Table ariaLabel={t("mfg.planning.demand")}>
            <THead>
              <TR>
                <TH>{t("mfg.col.number")}</TH>
                <TH>{t("mfg.demand.source")}</TH>
                <TH>{t("mfg.variant")}</TH>
                <TH>{t("mfg.qty")}</TH>
                <TH>{t("mfg.col.inProduction")}</TH>
                <TH>{t("mfg.col.due")}</TH>
                <TH>{t("mfg.col.actions")}</TH>
              </TR>
            </THead>
            <tbody>
              {demands.data!.demands.map((d) => (
                <TR key={d.id}>
                  <TD className="font-mono">{d.number}</TD>
                  <TD>
                    {t(`mfg.demand.source.${d.source}`)}
                    {d.orderNumber ? <span className="text-caption text-ink-600"> · {d.orderNumber}</span> : null}
                  </TD>
                  <TD>
                    {d.productName} · {d.variantTitle} <span className="font-mono text-caption">{d.sku}</span>
                  </TD>
                  <TD>{formatNumber(d.quantity)}</TD>
                  <TD>{formatNumber(d.allocatedQty)}</TD>
                  <TD>
                    {d.dueDate ? formatDate(d.dueDate) : "—"} <PriorityTag priority={d.priority} />
                  </TD>
                  <TD>
                    {canPlan && d.allocatedQty === 0 ? (
                      <Button size="sm" variant="danger-text" disabled={cancel.isPending} onClick={() => cancel.mutate(d.id)}>
                        {t("mfg.demand.cancel")}
                      </Button>
                    ) : null}
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
        </Card>
      )}
      {adding === "order" ? <FromOrderModal onClose={() => setAdding(null)} /> : null}
      {adding === "stock" ? <ForStockModal onClose={() => setAdding(null)} /> : null}
      {making ? (
        <NewOrderModal open initialProductId={making.productId} initialQty={making.qty} onClose={() => setMaking(null)} />
      ) : null}
    </div>
  );
}

function useDemandDone(onClose: () => void) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ["mfg-demands"] });
    void qc.invalidateQueries({ queryKey: ["mfg-planning"] });
    onClose();
  };
}

/** Made to order: every line of a sales order becomes demand. */
function FromOrderModal({ onClose }: { onClose: () => void }) {
  const t = useT();
  const { showToast } = useToast();
  const done = useDemandDone(onClose);
  const [orderNumber, setOrderNumber] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [priority, setPriority] = useState<Priority>("normal");
  const save = useMutation({
    mutationFn: () => createDemandFromOrder({ orderNumber: orderNumber.trim(), dueDate: dueDate || null, priority }),
    onSuccess: (r) => {
      showToast("success", t("mfg.demand.addedFromOrder", { count: formatNumber(r.demands.length) }));
      done();
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t("mfg.demand.fromOrder")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("mfg.cancel")}</Button>
          <Button disabled={!orderNumber.trim() || save.isPending} onClick={() => save.mutate()}>{t("mfg.demand.add")}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <Input label={t("mfg.demand.orderNumber")} placeholder="#1234" value={orderNumber} onChange={(e) => setOrderNumber(e.target.value)} />
        <div className="grid grid-cols-2 gap-3">
          <Input label={t("mfg.col.due")} type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          <Select
            label={t("mfg.priority")}
            value={priority}
            onChange={(e) => setPriority(e.target.value as Priority)}
            options={PRIORITIES.map((p) => ({ value: p, label: t(`mfg.priority.${p}`) }))}
          />
        </div>
        <p className="text-caption text-ink-600">{t("mfg.demand.fromOrderHint")}</p>
      </div>
    </Modal>
  );
}

/** Made to stock: pieces of one variant to replenish. */
function ForStockModal({ onClose }: { onClose: () => void }) {
  const t = useT();
  const { showToast } = useToast();
  const done = useDemandDone(onClose);
  const [search, setSearch] = useState("");
  const [productId, setProductId] = useState("");
  const [variantId, setVariantId] = useState("");
  const [qty, setQty] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [priority, setPriority] = useState<Priority>("normal");
  const products = useQuery({ queryKey: ["mfg-products", search], queryFn: () => listEngineeringProducts(search) });
  const product = useQuery({
    queryKey: ["mfg-product", productId],
    queryFn: () => getProductEngineering(productId),
    enabled: productId !== "",
  });
  const save = useMutation({
    mutationFn: () => createDemand({ variantId, quantity: wholeNumber(qty), dueDate: dueDate || null, priority, notes: null }),
    onSuccess: (d) => {
      showToast("success", t("mfg.demand.added", { number: d.number }));
      done();
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t("mfg.demand.forStock")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("mfg.cancel")}</Button>
          <Button disabled={!variantId || wholeNumber(qty) === 0 || save.isPending} onClick={() => save.mutate()}>{t("mfg.demand.add")}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <Input label={t("mfg.product.search")} value={search} onChange={(e) => setSearch(e.target.value)} />
        <Select
          label={t("mfg.product")}
          value={productId}
          onChange={(e) => {
            setProductId(e.target.value);
            setVariantId("");
          }}
          options={[
            { value: "", label: t("mfg.product.choose") },
            ...(products.data?.products ?? []).map((p) => ({ value: p.id, label: p.name })),
          ]}
        />
        {product.data ? (
          <Select
            label={t("mfg.variant")}
            value={variantId}
            onChange={(e) => setVariantId(e.target.value)}
            options={[
              { value: "", label: t("mfg.variant.choose") },
              ...product.data.variants.map((v) => ({ value: v.id, label: `${v.title} · ${v.sku}` })),
            ]}
          />
        ) : null}
        <div className="grid grid-cols-3 gap-3">
          <Input label={t("mfg.qty")} type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} />
          <Input label={t("mfg.col.due")} type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          <Select
            label={t("mfg.priority")}
            value={priority}
            onChange={(e) => setPriority(e.target.value as Priority)}
            options={PRIORITIES.map((p) => ({ value: p, label: t(`mfg.priority.${p}`) }))}
          />
        </div>
      </div>
    </Modal>
  );
}
