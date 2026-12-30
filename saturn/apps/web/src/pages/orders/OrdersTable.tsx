import { Link, useNavigate } from "react-router-dom";
import type { KeyboardEvent, ReactNode } from "react";

import { useT } from "../../lib/i18n";
import { formatDayAndTime, formatMoney, formatRelative } from "../../lib/format";
import {
  EmptyState,
  ErrorState,
  Skeleton,
  StaleDataNotice,
  StatusPill,
  Table,
  TD,
  TH,
  THead,
} from "../../components/ui";
import type { OrderListItem } from "../../lib/api/orders";
import { TagChips } from "./OrderTags";

export interface OrdersTableProps {
  rows: readonly OrderListItem[];
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
  emptyTitle: string;
  emptyDescription: string;
  footer?: ReactNode;
  /** Sits inside a panel that already draws the surface (no card of its own). */
  embedded?: boolean;
  /** When set, rows get a checkbox for bulk actions. */
  selection?: {
    selected: ReadonlySet<string>;
    toggle: (id: string) => void;
    toggleAll: (ids: string[]) => void;
  } | undefined;
  /** Which columns show (from the page's View menu); every column when absent. */
  isColumnVisible?: (key: string) => boolean;
}

const SKELETON_ROWS = 8;
const COLUMN_HEADERS = [
  "orders.columns.orderNumber",
  "orders.columns.customer",
  "orders.columns.governorate",
  "orders.columns.items",
  "orders.columns.total",
  "orders.columns.payment",
  "orders.columns.status",
  "orders.columns.created",
] as const;
/** The table's columns, for the page's View menu (the order number always shows). */
export const ORDERS_TABLE_COLUMNS: readonly string[] = COLUMN_HEADERS;
const NUMERIC_COLUMNS = new Set<string>(["orders.columns.items", "orders.columns.total"]);

/** Missing (real-data) cells render as a muted dash — never a fake value. */
function Cell({ value }: { value: string | null | undefined }) {
  if (value === undefined || value === null || value === "") {
    return <span className="text-ink-500">—</span>;
  }
  return <>{value}</>;
}

function Missing() {
  return <span className="text-ink-500">—</span>;
}

/** Clickable, keyboard-activatable row (Enter/Space) with zebra + focus ring. */
function Row({
  children,
  onActivate,
}: {
  children: ReactNode;
  onActivate: () => void;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLTableRowElement>): void => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onActivate();
    }
  };
  return (
    <tr
      tabIndex={0}
      onClick={onActivate}
      onKeyDown={onKeyDown}
      className="cursor-pointer border-b border-ink-200 transition-colors duration-100 last:border-b-0 hover:bg-ink-100/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
    >
      {children}
    </tr>
  );
}

function PaymentCell({ method }: { method: string | undefined }) {
  const t = useT();
  if (method === undefined || method === "") {
    return <Missing />;
  }
  if (method === "cod" || method === "prepaid") {
    return (
      <span className="whitespace-nowrap text-ink-700">{t(`orders.payment.${method}`)}</span>
    );
  }
  return <span className="whitespace-nowrap text-ink-700">{method}</span>;
}

/**
 * Orders list table. Rows navigate to the detail page on click and via
 * keyboard (Enter/Space); the order-number cell carries a real link for
 * screen-reader and modifier-click semantics.
 */
export function OrdersTable({
  rows,
  isLoading,
  isError,
  error,
  onRetry,
  emptyTitle,
  emptyDescription,
  footer,
  selection,
  embedded = false,
  isColumnVisible = () => true,
}: OrdersTableProps) {
  const t = useT();
  const columns = COLUMN_HEADERS.filter((key) => key === "orders.columns.orderNumber" || isColumnVisible(key));
  const show = (key: (typeof COLUMN_HEADERS)[number]): boolean => columns.includes(key);
  const navigate = useNavigate();

  const openDetail = (row: OrderListItem): void => {
    void navigate(`/orders/${encodeURIComponent(row.id)}`);
  };

  if (isLoading) {
    return (
      <div
        role="status"
        aria-busy="true"
        className={embedded ? "" : "rounded-lg bg-surface shadow-sm"}
      >
        <Table ariaLabel={t("orders.title")}>
          <THead>
            <tr>
              {columns.map((key) => (
                <TH key={key} numeric={NUMERIC_COLUMNS.has(key)}>{t(key)}</TH>
              ))}
            </tr>
          </THead>
          <tbody>
            {Array.from({ length: SKELETON_ROWS }, (_, index) => (
              <tr key={index} className="border-b border-ink-200">
                {columns.map((key) => (
                  <TD key={key}>
                    <Skeleton className="h-4 w-full min-w-16" />
                  </TD>
                ))}
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    );
  }

  // A failed background refresh keeps the rows on screen.
  if (isError && rows.length === 0) {
    return (
      <ErrorState
        error={error}
        onRetry={onRetry}
        className={embedded ? "" : "rounded-lg bg-surface shadow-sm"}
      />
    );
  }

  if (rows.length === 0) {
    return (
      <EmptyState
        title={emptyTitle}
        description={emptyDescription}
        action={footer}
        className={embedded ? "" : "rounded-lg bg-surface shadow-sm"}
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {isError ? <StaleDataNotice onRetry={onRetry} /> : null}
      {/* Phones: one card per order with what decides the next step. */}
      <ul role="list" aria-label={t("orders.title")} className={`flex flex-col divide-y divide-ink-200 overflow-hidden lg:hidden ${embedded ? "border-t border-ink-200" : "rounded-lg bg-surface shadow-sm"}`}>
        {rows.map((row) => (
          <li key={row.id} className="flex items-start gap-3 px-4 py-3">
            {selection ? (
              <input
                type="checkbox"
                aria-label={t("orders.bulk.select", { order: row.orderNumber })}
                className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-primary"
                checked={selection.selected.has(row.id)}
                onChange={() => selection.toggle(row.id)}
              />
            ) : null}
            <Link to={`/orders/${encodeURIComponent(row.id)}`} className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="flex items-center justify-between gap-2">
                <span className="font-mono font-semibold text-primary">{row.orderNumber}</span>
                <StatusPill kind={{ type: "order", status: row.status }} />
              </span>
              <span className="flex items-center justify-between gap-2 text-body2">
                <span className="truncate text-ink-900">{row.customerName ?? "—"}</span>
                <span className="shrink-0 font-medium text-ink-900 tabular-nums">
                  {row.totalMinor === undefined ? "—" : formatMoney(row.totalMinor, row.currency)}
                </span>
              </span>
              <span className="flex items-center justify-between gap-2 text-caption text-ink-600">
                <span className="truncate">
                  {[row.governorate, t("orders.placedAt", formatDayAndTime(row.createdAt))].filter(Boolean).join(" · ")}
                </span>
                <PaymentCell method={row.paymentMethod ?? undefined} />
              </span>
              <TagChips tags={row.tags} />
            </Link>
          </li>
        ))}
      </ul>
      <div className={`hidden lg:block ${embedded ? "border-t border-ink-200" : "rounded-lg bg-surface shadow-sm"}`}>
        <Table ariaLabel={t("orders.title")}>
          <THead>
            <tr>
              {selection ? (
                <TH>
                  <input
                    type="checkbox"
                    aria-label={t("orders.bulk.selectAll")}
                    className="h-4 w-4 cursor-pointer accent-primary"
                    checked={rows.length > 0 && rows.every((r) => selection.selected.has(r.id))}
                    onChange={() => selection.toggleAll(rows.map((r) => r.id))}
                  />
                </TH>
              ) : null}
              {columns.map((key) => (
                <TH key={key} numeric={NUMERIC_COLUMNS.has(key)}>{t(key)}</TH>
              ))}
            </tr>
          </THead>
          <tbody>
            {rows.map((row) => (
              <Row key={row.id} onActivate={() => openDetail(row)}>
                {selection ? (
                  <TD>
                    <input
                      type="checkbox"
                      aria-label={t("orders.bulk.select", { order: row.orderNumber })}
                      className="h-4 w-4 cursor-pointer accent-primary"
                      checked={selection.selected.has(row.id)}
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                      onChange={() => selection.toggle(row.id)}
                    />
                  </TD>
                ) : null}
                <TD>
                  <Link
                    to={`/orders/${encodeURIComponent(row.id)}`}
                    className="font-mono font-semibold text-primary hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                  >
                    {row.orderNumber}
                  </Link>
                  {row.sourceOrderName && row.sourceOrderName !== row.orderNumber ? (
                    <div className="font-mono text-caption text-ink-500" dir="ltr">
                      {t("orders.shopifyNumber", { name: row.sourceOrderName })}
                    </div>
                  ) : null}
                  <TagChips tags={row.tags} />
                </TD>
                {show("orders.columns.customer") ? (
                  <TD>
                    <div className="flex flex-col gap-0.5">
                      <Cell value={row.customerName} />
                      <span
                        className="font-mono text-caption text-ink-500"
                        dir="ltr"
                      >
                        <Cell value={row.customerPhone} />
                      </span>
                    </div>
                  </TD>
                ) : null}
                {show("orders.columns.governorate") ? (
                  <TD>
                    <Cell value={row.governorate} />
                  </TD>
                ) : null}
                {show("orders.columns.items") ? (
                  <TD numeric>
                    {row.itemsCount === undefined ? (
                      <Missing />
                    ) : (
                      t(
                        row.itemsCount === 1
                          ? "orders.itemsCountOne"
                          : "orders.itemsCount",
                        {
                          count: row.itemsCount,
                        },
                      )
                    )}
                  </TD>
                ) : null}
                {show("orders.columns.total") ? (
                  <TD numeric className="font-medium text-ink-900">
                    {row.totalMinor === undefined ? (
                      <Missing />
                    ) : (
                      formatMoney(row.totalMinor, row.currency)
                    )}
                  </TD>
                ) : null}
                {show("orders.columns.payment") ? (
                  <TD>
                    <PaymentCell method={row.paymentMethod ?? undefined} />
                  </TD>
                ) : null}
                {show("orders.columns.status") ? (
                  <TD>
                    <StatusPill kind={{ type: "order", status: row.status }} />
                  </TD>
                ) : null}
                {show("orders.columns.created") ? (
                  <TD className="whitespace-nowrap text-ink-500">
                    <time dateTime={row.createdAt} title={formatRelative(row.createdAt)}>
                      {t("orders.placedAt", formatDayAndTime(row.createdAt))}
                    </time>
                  </TD>
                ) : null}
              </Row>
            ))}
          </tbody>
        </Table>
      </div>
      {footer}
    </div>
  );
}
