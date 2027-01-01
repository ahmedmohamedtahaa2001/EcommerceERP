import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { BulkLeftOver, OrdersBulkBar, type BulkResult } from "./OrdersBulkBar";
import { lateDay } from "./order-lines";
import { useSession } from "../../lib/auth/store";

import { useT } from "../../lib/i18n";
import { downloadExport, saveBlob } from "../../lib/api/exports";
import { problemMessage } from "../../lib/api/problem-message";
import { useApprovedPolicy, useCan } from "../../lib/auth/use-can";
import { getOrdersSummary, listOrdersPage, windowParams } from "../../lib/api/orders";
import type { OrderListItem } from "../../lib/api/orders";
import { Button, ErrorState, PageHeader, Segmented, useToast, ViewMenu } from "../../components/ui";
import { HeldOrdersNotice } from "../../components/held-orders/HeldOrdersNotice";
import { OrdersFilters } from "./OrdersFilters";
import { useColumnPrefs } from "../../lib/ui-prefs/columns";
import {
  MORE_FILTER_KEYS,
  OrdersMoreFilters,
  dayEnd,
  dayStart,
  toMinor,
  type MoreFilterValues,
} from "./OrdersMoreFilters";
import { SavedViews } from "./SavedViews";
import { ORDERS_TABLE_COLUMNS, OrdersTable } from "./OrdersTable";
import { ORDER_STAGES, isStageId, stageOf } from "../../lib/orders/stages";
import {
  DEFAULT_RANGE,
  ORDER_RANGES,
  isOrderRange,
  nextRange,
  rangeSince,
  summaryCounts,
  summaryTotals,
  type OrderRange,
} from "../../lib/orders/ranges";
import { formatMoney, formatNumber } from "../../lib/format";
import { StatCard } from "../../components/ui";

const PAGE_SIZE = 50;

/**
 * Orders list (`/orders`). Opens on the last 3 days and loads 50 orders at a
 * time as you scroll; when a window runs out it offers the next wider one
 * (this week, 2 weeks, this month…). Counts and totals come from the server
 * summary, so they are exact for the whole window, not just the loaded rows.
 * Filters live in URL search params.
 */
export function OrdersPage() {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkResult, setBulkResult] = useState<BulkResult | null>(null);
  const canWrite = (useSession().session?.user.permissions ?? []).includes(
    "orders:write",
  );
  const t = useT();
  const columnPrefs = useColumnPrefs("orders", ["orders.columns.orderNumber"]);
  const [searchParams, setSearchParams] = useSearchParams();

  const rawStage = searchParams.get("stage") ?? "";
  const legacyStatus = searchParams.get("status") ?? "";
  // An old link with only ?status= still works: its stage is implied.
  const stage = isStageId(rawStage) ? rawStage : (stageOf(legacyStatus) ?? "");
  const status = legacyStatus;
  const query = searchParams.get("q") ?? "";
  const channel = searchParams.get("channel") ?? "";
  const rawRange = searchParams.get("range") ?? "";
  const range: OrderRange = isOrderRange(rawRange) ? rawRange : DEFAULT_RANGE;
  const search = useDebounced(query.trim(), 300);

  const setParam = (key: string, value: string): void => {
    const next = new URLSearchParams(searchParams);
    if (value === "" || (key === "range" && value === DEFAULT_RANGE)) {
      next.delete(key);
    } else {
      next.set(key, value);
    }
    setSearchParams(next, { replace: true });
  };

  const more = Object.fromEntries(
    MORE_FILTER_KEYS.map((key) => [key, searchParams.get(key) ?? ""]),
  ) as MoreFilterValues;
  const product = useDebounced(more.product.trim(), 300);
  const extra = {
    until: dayEnd(more.to),
    governorate: more.gov || undefined,
    payment: more.pay || undefined,
    financial: more.fin || undefined,
    courier: more.courier || undefined,
    notes: more.notes || undefined,
    minTotalMinor: toMinor(more.min),
    maxTotalMinor: toMinor(more.max),
    product: product || undefined,
    tag: more.tag || undefined,
  };
  const extraKey = JSON.stringify(extra);

  // A search looks through every order; chosen dates replace the window.
  const since = search ? undefined : more.from || more.to ? dayStart(more.from) : rangeSince(range);
  const stageStatuses: readonly string[] =
    stage === "" ? [] : (ORDER_STAGES.find((s) => s.id === stage)?.statuses ?? []);
  const statuses = status !== "" ? [status] : stageStatuses;

  const summaryQuery = useQuery({
    queryKey: ["orders", "summary", since ?? "all", channel, search, extraKey],
    queryFn: () => getOrdersSummary({ since, channel, q: search, ...extra }),
    placeholderData: keepPreviousData,
  });
  const ordersQuery = useInfiniteQuery({
    queryKey: ["orders", "window", since ?? "all", statuses.join(","), channel, search, extraKey],
    queryFn: ({ pageParam }) =>
      listOrdersPage({ since, statuses, channel, q: search, ...extra }, { cursor: pageParam, limit: PAGE_SIZE }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  // Chosen rows belong to the list they were chosen in: another filter starts empty.
  const listKey = `${since ?? "all"}|${statuses.join(",")}|${channel}|${search}|${extraKey}`;
  // While an action runs, its bar stays, so that nobody starts a second one unseen.
  const [bulkBusy, setBulkBusy] = useState(false);
  useEffect(() => setSelected(new Set()), [listKey]);

  // Late orders of every date, and the same ones the card opens.
  const late = lateDay();
  const lateQuery = useQuery({ queryKey: ["orders", "summary", "late", late], queryFn: () => getOrdersSummary({ until: dayEnd(late) }) });
  const lateCount = lateQuery.data ? summaryCounts(lateQuery.data.statuses).byStage.action : undefined;

  const { showToast } = useToast();
  const approved = useApprovedPolicy();
  const mayExport = useCan("orders:export") || !approved;
  const download = useMutation({
    mutationFn: () => downloadExport("orders", windowParams({ since, statuses, channel, q: search, ...extra })),
    onSuccess: ({ blob, filename }) => saveBlob(blob, filename),
    onError: (e) => showToast("error", problemMessage(e, t("orders.download.failed"))),
  });

  const rows: readonly OrderListItem[] = ordersQuery.data?.pages.flatMap((p) => p.orders) ?? [];
  const summary = summaryQuery.data;
  const counts = summary ? summaryCounts(summary.statuses) : null;
  const totals = summary ? summaryTotals(summary.statuses, statuses) : null;
  const currency = summary?.currency ?? "EGP";
  const wider = search ? null : nextRange(range);

  // Loads the next page when the bottom of the list comes into view.
  const sentinel = useRef<HTMLDivElement | null>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = ordersQuery;
  useEffect(() => {
    const node = sentinel.current;
    if (!node || !hasNextPage) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
      },
      { rootMargin: "400px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const rangeOptions = ORDER_RANGES.map((value) => ({ value, label: t(`orders.range.${value}`) }));

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t("orders.title")}
        description={t("orders.description")}
        actions={
          <>
            <SavedViews query={searchParams.toString()} onOpen={(view) => { setSelected(new Set()); setSearchParams(new URLSearchParams(view)); }} />
            {canWrite ? <Link to="/orders/new"><Button>{t("orders.new")}</Button></Link> : null}
            <Link to="/orders/board">
              <Button variant="outlined">{t("board.boardView")}</Button>
            </Link>
          </>
        }
      />

      <HeldOrdersNotice />
      {summaryQuery.isError ? <ErrorState error={summaryQuery.error} onRetry={() => void summaryQuery.refetch()} /> : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented
          ariaLabel={t("orders.range.label")}
          options={rangeOptions}
          value={range}
          onChange={(value) => setParam("range", value)}
          className="max-w-full overflow-x-auto scroll-thin"
        />
        {search ? (
          <span className="text-caption text-ink-600">{t("orders.range.searchAll")}</span>
        ) : null}
      </div>

      <div className="kpi-strip grid grid-cols-2 lg:grid-cols-4">
        <StatCard
          label={t("orders.summary.count")}
          value={totals ? formatNumber(totals.count) : "—"}
          loading={summaryQuery.isLoading}
          hint={counts ? t("orders.summary.ofAll", { total: formatNumber(counts.total) }) : undefined}
        />
        <StatCard
          label={t("orders.summary.value")}
          value={<span dir="ltr">{totals ? formatMoney(totals.valueMinor, currency) : "—"}</span>}
          loading={summaryQuery.isLoading}
          hint={
            totals && totals.count > 0
              ? t("orders.summary.average", {
                  amount: formatMoney(Math.round(totals.valueMinor / totals.count), currency),
                })
              : undefined
          }
        />
        <StatCard
          label={t("orders.summary.cod")}
          value={<span dir="ltr">{totals ? formatMoney(totals.codMinor, currency) : "—"}</span>}
          loading={summaryQuery.isLoading}
          hint={totals ? t("orders.summary.codOrders", { count: totals.codCount }) : undefined}
        />
        <StatCard
          label={t("orders.summary.stale")}
          value={lateCount === undefined ? "—" : formatNumber(lateCount)}
          tone={lateCount ? "warning" : "neutral"}
          loading={lateQuery.isLoading}
          hint={t("orders.summary.staleHint")}
          to={lateCount ? `/orders?stage=action&range=all&to=${late}` : undefined}
        />
      </div>

      <section aria-label={t("orders.title")} className="rounded-xl bg-surface shadow-sm">
        <div className="flex flex-col gap-3 px-4 pb-3 pt-2 sm:px-5">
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
        extra={
          <OrdersMoreFilters
            values={more}
            onChange={(key, value) => setParam(key, value)}
            onClear={() => {
              const next = new URLSearchParams(searchParams);
              for (const key of MORE_FILTER_KEYS) next.delete(key);
              setSearchParams(next, { replace: true });
            }}
          />
        }
      />

      <div className="flex items-center justify-between gap-3">
        <p className="text-caption text-ink-600" role="status">
          {t("orders.range.loaded", {
            shown: formatNumber(rows.length),
            total: formatNumber(totals?.count ?? rows.length),
          })}
        </p>
        {mayExport ? (
          <Button size="sm" variant="ghost" className="ms-auto" loading={download.isPending} disabled={(totals?.count ?? 0) === 0} onClick={() => download.mutate()}>
            {t("orders.download")}
          </Button>
        ) : null}
        <ViewMenu
          className="hidden lg:inline-block"
          prefs={columnPrefs}
          columns={ORDERS_TABLE_COLUMNS.map((key) => ({
            key,
            label: t(key),
            locked: key === "orders.columns.orderNumber",
          }))}
        />
      </div>
        </div>

      {selected.size > 0 || bulkBusy ? (
        <OrdersBulkBar
          onBusy={setBulkBusy}
          orders={rows.filter((r) => selected.has(r.id)).map((r) => ({ id: r.id, orderNumber: r.orderNumber, status: r.status }))}
          onDone={(result) => { setSelected(new Set()); setBulkResult(result ?? null); }}
        />
      ) : null}
      {bulkResult ? <BulkLeftOver result={bulkResult} onClose={() => setBulkResult(null)} /> : null}
      <OrdersTable
        embedded
        isColumnVisible={columnPrefs.isVisible}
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
        rows={rows}
        isLoading={ordersQuery.isLoading}
        isError={ordersQuery.isError}
        error={ordersQuery.error}
        onRetry={() => void ordersQuery.refetch()}
        emptyTitle={t("orders.empty.title")}
        emptyDescription={t("orders.empty.hint")}
        footer={
          <div ref={sentinel} className="flex min-h-12 flex-col items-center justify-center gap-2 py-3">
            {isFetchingNextPage ? (
              <span className="text-caption text-ink-600">{t("orders.range.loading")}</span>
            ) : hasNextPage ? (
              <Button variant="ghost" size="sm" onClick={() => void fetchNextPage()}>
                {t("orders.range.more")}
              </Button>
            ) : rows.length > 0 || wider ? (
              <>
                <span className="text-caption text-ink-600">
                  {t("orders.range.end", { range: t(`orders.range.${range}`) })}
                </span>
                {wider ? (
                  <Button variant="outlined" size="sm" onClick={() => setParam("range", wider)}>
                    {t("orders.range.wider", { range: t(`orders.range.${wider}`) })}
                  </Button>
                ) : null}
              </>
            ) : null}
          </div>
        }
      />
      </section>
    </div>
  );
}

/** The value, once it has stopped changing for `ms` (search as you type). */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
