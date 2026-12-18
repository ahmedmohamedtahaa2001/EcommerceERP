import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import {
  Avatar,
  Button,
  EmptyState,
  ErrorState,
  PageHeader,
  SearchBar,
  Skeleton,
  StatCard,
  Tag,
} from "../../components/ui";
import {
  getCustomerSummary,
  type CustomerRecord,
} from "../../lib/api/customers";
import {
  formatDate,
  formatMoney,
  formatNumber,
  formatRelative,
} from "../../lib/format";
import { useT } from "../../lib/i18n";
import { useSession } from "../../lib/auth/store";
import { useCustomersQuery } from "./hooks";
import {
  CustomerFiltersPanel,
  EMPTY_CUSTOMER_FILTERS,
  toCustomerFilters,
  type CustomerFilterValues,
} from "./CustomerFiltersPanel";

const SEARCH_DEBOUNCE_MS = 300;
const DAY_ONLY: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "short",
  day: "numeric",
};

/**
 * Customers: headline numbers, then every customer with their order history
 * (orders, total spent, last order) so the best and the lapsed ones stand
 * out. The whole row opens the profile; search covers name, phone and email.
 */
export function CustomersPage() {
  const t = useT();
  const navigate = useNavigate();
  const { session } = useSession();
  const [search, setSearch] = useState("");
  const [submitted, setSubmitted] = useState("");

  useEffect(() => {
    const timer = setTimeout(
      () => setSubmitted(search.trim()),
      SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [search]);

  const [filterValues, setFilterValues] = useState<CustomerFilterValues>(EMPTY_CUSTOMER_FILTERS);
  const [filters, setFilters] = useState(toCustomerFilters(EMPTY_CUSTOMER_FILTERS));
  useEffect(() => {
    // Typed amounts wait a moment, like the search.
    const timer = setTimeout(() => setFilters(toCustomerFilters(filterValues)), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [filterValues]);

  const query = useCustomersQuery(submitted, filters);
  const summary = useQuery({
    queryKey: ["customers-summary"],
    queryFn: getCustomerSummary,
  });
  const customers = query.data?.pages.flatMap((page) => page.customers) ?? [];
  const canManage =
    session?.user.permissions?.includes("customers:write") ?? false;
  const s = summary.data;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("customers.title")}
        description={t("customers.description")}
        actions={
          canManage ? (
            <Button onClick={() => void navigate("/customers/new")}>
              {t("customers.newCustomer")}
            </Button>
          ) : undefined
        }
      />

      <section
        aria-label={t("customers.summary")}
        className="kpi-strip grid grid-cols-2 lg:grid-cols-4"
      >
        <StatCard
          loading={summary.isLoading}
          label={t("customers.stat.total")}
          value={s ? formatNumber(s.total) : "—"}
        />
        <StatCard
          loading={summary.isLoading}
          label={t("customers.stat.withOrders")}
          value={s ? formatNumber(s.withOrders) : "—"}
          hint={
            s && s.total > 0
              ? t("customers.stat.ofAll", {
                  pct: formatNumber(Math.round((s.withOrders / s.total) * 100)),
                })
              : undefined
          }
        />
        <StatCard
          loading={summary.isLoading}
          label={t("customers.stat.repeat")}
          value={s ? formatNumber(s.repeat) : "—"}
          hint={
            s && s.withOrders > 0
              ? t("customers.stat.repeatRate", {
                  pct: formatNumber(
                    Math.round((s.repeat / s.withOrders) * 100),
                  ),
                })
              : undefined
          }
        />
        <StatCard
          loading={summary.isLoading}
          label={t("customers.stat.new")}
          value={s ? formatNumber(s.newThisMonth) : "—"}
        />
      </section>

      <div className="rounded-lg bg-surface shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-200 p-4">
          <SearchBar
            value={search}
            onChange={setSearch}
            placeholder={t("customers.search.placeholder")}
            className="w-full sm:max-w-sm"
            aria-label={t("customers.searchAria")}
          />
          {customers.length > 0 ? (
            <span className="text-caption text-ink-600">
              {t("customers.showing", {
                count: formatNumber(customers.length),
              })}
            </span>
          ) : null}
        </div>
        <div className="pt-3">
          <CustomerFiltersPanel values={filterValues} onChange={setFilterValues} />
        </div>

        {query.isLoading ? (
          <div className="space-y-3 p-4">
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} className="h-12" />
            ))}
          </div>
        ) : query.isError ? (
          <ErrorState
            error={query.error}
            onRetry={() => void query.refetch()}
          />
        ) : customers.length === 0 ? (
          <EmptyState
            title={
              submitted ? t("customers.noMatch") : t("customers.emptyTitle")
            }
            description={
              submitted
                ? t("customers.noMatchHint")
                : t("customers.emptyDescription")
            }
          />
        ) : (
          <>
            <CustomersTable customers={customers} canManage={canManage} />
            {query.hasNextPage ? (
              <div className="flex justify-center border-t border-ink-200 p-3">
                <Button
                  variant="ghost"
                  loading={query.isFetchingNextPage}
                  onClick={() => void query.fetchNextPage()}
                >
                  {t("customers.loadMore")}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

function CustomersTable({
  customers,
  canManage,
}: {
  customers: CustomerRecord[];
  canManage: boolean;
}) {
  const t = useT();
  const navigate = useNavigate();
  const open = (id: string, edit = false) =>
    void navigate(`/customers/${id}${edit ? "?edit=1" : ""}`);

  return (
    <>
      <ul
        className="divide-y divide-ink-200 md:hidden"
        aria-label={t("customers.ariaLabel")}
      >
        {customers.map((c) => {
          const name = c.fullName ?? t("customers.noName");
          const orders = c.stats?.ordersCount ?? 0;
          return (
            <li key={c.id}>
              <Link
                to={`/customers/${c.id}`}
                className="flex items-start gap-3 p-4 transition-colors duration-150 hover:bg-primary-lightest/60"
              >
                <Avatar name={name} size="md" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-semibold text-ink-900">
                      {name}
                    </span>
                    {c.stats && c.stats.totalSpentMinor > 0 ? (
                      <span className="whitespace-nowrap font-semibold text-ink-900">
                        {formatMoney(
                          c.stats.totalSpentMinor,
                          c.stats.currency ?? "EGP",
                        )}
                      </span>
                    ) : null}
                  </div>
                  <span dir="ltr" className="block text-caption text-ink-600">
                    {c.phone}
                  </span>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-caption text-ink-600">
                    <span>
                      {t("customers.ordersCount", {
                        count: formatNumber(orders),
                      })}
                    </span>
                    {orders > 1 ? (
                      <Tag tone="success">{t("customers.repeatTag")}</Tag>
                    ) : null}
                    <span>·</span>
                    <span>
                      {c.stats?.lastOrderAt
                        ? formatRelative(c.stats.lastOrderAt)
                        : t("customers.noOrders")}
                    </span>
                  </div>
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
      <div className="relative hidden overflow-x-auto md:block">
        <table
          className="w-full min-w-[760px] text-body2"
          aria-label={t("customers.ariaLabel")}
        >
          <thead className="bg-ink-100/60 text-caption font-semibold text-ink-600">
            <tr>
              <th className="px-4 py-3 text-start">
                {t("customers.col.customer")}
              </th>
              <th className="px-4 py-3 text-start">
                {t("customers.col.phone")}
              </th>
              <th className="px-4 py-3 text-end">
                {t("customers.col.orders")}
              </th>
              <th className="px-4 py-3 text-end">{t("customers.col.spent")}</th>
              <th className="px-4 py-3 text-start">
                {t("customers.col.lastOrder")}
              </th>
              <th className="px-4 py-3 text-start">
                {t("customers.col.created")}
              </th>
              {canManage ? (
                <th className="w-px px-4 py-3">
                  <span className="sr-only">{t("customers.col.actions")}</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {customers.map((c) => {
              const name = c.fullName ?? t("customers.noName");
              const orders = c.stats?.ordersCount ?? 0;
              return (
                <tr
                  key={c.id}
                  onClick={() => open(c.id)}
                  className="cursor-pointer border-t border-ink-200 transition-colors duration-150 hover:bg-primary-lightest/60"
                >
                  <td className="px-4 py-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <Avatar name={name} size="sm" />
                      <div className="min-w-0">
                        <Link
                          to={`/customers/${c.id}`}
                          onClick={(e) => e.stopPropagation()}
                          className="block truncate font-semibold text-ink-900 hover:text-primary hover:underline"
                        >
                          {name}
                        </Link>
                        <span
                          dir="ltr"
                          className={`block truncate text-caption ${c.email ? "text-ink-600" : "text-ink-500"}`}
                        >
                          {c.email ?? t("customers.noEmail")}
                        </span>
                      </div>
                    </div>
                  </td>
                  <td
                    className="whitespace-nowrap px-4 py-3 font-mono text-caption text-ink-700"
                    dir="ltr"
                  >
                    {c.phone}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-end">
                    {orders > 1 ? (
                      <Tag tone="success" className="me-2">
                        {t("customers.repeatTag")}
                      </Tag>
                    ) : null}
                    <span className="font-semibold text-ink-900">
                      {formatNumber(orders)}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-end font-semibold text-ink-900">
                    {c.stats && c.stats.totalSpentMinor > 0 ? (
                      formatMoney(
                        c.stats.totalSpentMinor,
                        c.stats.currency ?? "EGP",
                      )
                    ) : (
                      <span className="font-normal text-ink-500">—</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-ink-700">
                    {c.stats?.lastOrderAt ? (
                      formatRelative(c.stats.lastOrderAt)
                    ) : (
                      <span className="text-ink-500">
                        {t("customers.noOrders")}
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-ink-600">
                    {formatDate(c.createdAt, undefined, DAY_ONLY)}
                  </td>
                  {canManage ? (
                    <td className="whitespace-nowrap px-4 py-3 text-end">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={(e) => {
                          e.stopPropagation();
                          open(c.id, true);
                        }}
                        aria-label={t("customers.editName", { name })}
                      >
                        {t("customers.edit")}
                      </Button>
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
