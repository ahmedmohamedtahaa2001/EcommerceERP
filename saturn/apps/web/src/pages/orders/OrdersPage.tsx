import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { OrdersBulkBar } from "./OrdersBulkBar";
import { useSession } from "../../lib/auth/store";

import { useT } from "../../lib/i18n";
import { listOrders } from "../../lib/api/orders";
import type { OrderListItem } from "../../lib/api/orders";
import { Button, PageHeader, Pagination } from "../../components/ui";
import { OrdersFilters } from "./OrdersFilters";
import { OrdersTable } from "./OrdersTable";
import { ORDER_STAGES, countOrders, isStageId, stageOf } from "../../lib/orders/stages";
import { formatMoney, formatNumber } from "../../lib/format";
import { StatCard } from "../../components/ui";

const PAGE_SIZE = 10;

/**
 * Orders list (`/orders`). Reads `GET /v1/orders`; filters and pagination
 * live in URL search params.
 */
export function OrdersPage() {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const canWrite = (useSession().session?.user.permissions ?? []).includes(
    "orders:write",
  );
  const t = useT();
  const [searchParams, setSearchParams] = useSearchParams();

  const rawStage = searchParams.get("stage") ?? "";
  const legacyStatus = searchParams.get("status") ?? "";
  // An old link with only ?status= still works: its stage is implied.
  const stage = isStageId(rawStage) ? rawStage : (stageOf(legacyStatus) ?? "");
  const status = legacyStatus;
  const query = searchParams.get("q") ?? "";
  const channel = searchParams.get("channel") ?? "";
  const requestedPage = Math.max(
    1,
    Number(searchParams.get("page") ?? "1") || 1,
  );

  const setParam = (key: string, value: string): void => {
    const next = new URLSearchParams(searchParams);
    if (value === "" || (key === "page" && value === "1")) {
      next.delete(key);
    } else {
      next.set(key, value);
    }
    if (key !== "page") {
      next.delete("page");
    }
    setSearchParams(next, { replace: true });
  };

  // One list of every order: the stage tabs show live counts and switching
  // between them needs no new request.
  const ordersQuery = useQuery({
    queryKey: ["orders", "list", ""],
    queryFn: () => listOrders({}),
  });

  const allRows: readonly OrderListItem[] = ordersQuery.data?.orders ?? [];
  const counts = ordersQuery.data ? { total: allRows.length, ...countOrders(allRows) } : null;
  const stageStatuses: readonly string[] =
    stage === "" ? [] : (ORDER_STAGES.find((s) => s.id === stage)?.statuses ?? []);
  const sourceRows = allRows.filter(
    (row) =>
      (status === "" || row.status === status) &&
      (stage === "" || stageStatuses.includes(row.status)),
  );

  const trimmedQuery = query.trim().toLowerCase();
  const filteredRows = sourceRows.filter((row) => {
    const matchesQuery =
      trimmedQuery === "" ||
      row.orderNumber.toLowerCase().includes(trimmedQuery) ||
      (row.customerPhone ?? "").includes(trimmedQuery);
    const matchesChannel = channel === "" || row.channel === channel;
    return matchesQuery && matchesChannel;
  });

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const page = Math.min(requestedPage, totalPages);
  const pageRows = filteredRows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const rangeEnd = Math.min(page * PAGE_SIZE, filteredRows.length);
  const rangeStart = filteredRows.length === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const valueMinor = filteredRows.reduce((sum, row) => sum + row.totalMinor, 0);
  const currency = filteredRows[0]?.currency ?? "EGP";
  const cod = filteredRows.filter((row) => row.paymentMethod === "cod");
  const codMinor = cod.reduce((sum, row) => sum + row.totalMinor, 0);
  const now = Date.now();
  const stale = filteredRows.filter(
    (row) =>
      stageOf(row.status) === "action" && now - new Date(row.createdAt).getTime() > 3 * 86_400_000,
  ).length;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t("orders.title")}
        description={t("orders.description")}
        actions={
          <Link to="/orders/board">
            <Button variant="outlined">{t("board.boardView")}</Button>
          </Link>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label={t("orders.summary.count")}
          value={formatNumber(filteredRows.length)}
          loading={ordersQuery.isLoading}
          hint={t("orders.summary.ofAll", { total: formatNumber(allRows.length) })}
        />
        <StatCard
          label={t("orders.summary.value")}
          value={<span dir="ltr">{formatMoney(valueMinor, currency)}</span>}
          loading={ordersQuery.isLoading}
          hint={
            filteredRows.length > 0
              ? t("orders.summary.average", {
                  amount: formatMoney(Math.round(valueMinor / filteredRows.length), currency),
                })
              : undefined
          }
        />
        <StatCard
          label={t("orders.summary.cod")}
          value={<span dir="ltr">{formatMoney(codMinor, currency)}</span>}
          loading={ordersQuery.isLoading}
          hint={t("orders.summary.codOrders", { count: cod.length })}
        />
        <StatCard
          label={t("orders.summary.stale")}
          value={formatNumber(stale)}
          tone={stale > 0 ? "warning" : "neutral"}
          loading={ordersQuery.isLoading}
          hint={t("orders.summary.staleHint")}
          to={stale > 0 ? "/orders?stage=action" : undefined}
        />
      </div>

      <OrdersFilters
        stage={stage}
        counts={counts}
        onStageChange={(value) => {
          const next = new URLSearchParams(searchParams);
          if (value === "") next.delete("stage");
          else next.set("stage", value);
          next.delete("status");
          next.delete("page");
          setSearchParams(next, { replace: true });
        }}
        status={status}
        query={query}
        channel={channel}
        onStatusChange={(value) => setParam("status", value)}
        onQueryChange={(value) => setParam("q", value)}
        onChannelChange={(value) => setParam("channel", value)}
      />

      <p className="text-caption text-ink-600" role="status">
        {t("table.showing", {
          from: rangeStart,
          to: rangeEnd,
          total: filteredRows.length,
        })}
      </p>

      {selected.size > 0 ? (
        <OrdersBulkBar
          ids={[...selected]}
          onDone={() => setSelected(new Set())}
        />
      ) : null}
      <OrdersTable
        selection={
          canWrite
            ? {
                selected,
                toggle: (id) =>
                  setSelected((s) => {
                    const n = new Set(s);
                    if (n.has(id)) n.delete(id);
                    else n.add(id);
                    return n;
                  }),
                toggleAll: (ids) =>
                  setSelected((s) =>
                    ids.every((id) => s.has(id)) ? new Set() : new Set(ids),
                  ),
              }
            : undefined
        }
        rows={pageRows}
        isLoading={ordersQuery.isLoading}
        isError={ordersQuery.isError}
        error={ordersQuery.error}
        onRetry={() => void ordersQuery.refetch()}
        emptyTitle={t("orders.empty.title")}
        emptyDescription={t("orders.empty.hint")}
        footer={
          <Pagination
            page={page}
            totalPages={totalPages}
            onPageChange={(next) => setParam("page", String(next))}
            className="justify-center"
          />
        }
      />
    </div>
  );
}
