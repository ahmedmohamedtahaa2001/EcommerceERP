"use client";

import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import {
  Breadcrumbs,
  Button,
  EmptyState,
  ErrorState,
  PageHeader,
  SearchBar,
  Skeleton,
  Table,
  TD,
  TH,
  THead,
  TR,
} from "../../components/ui";
import type { CustomerRecord } from "../../lib/api/customers";
import { formatDate } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { useCustomersQuery } from "./hooks";
import { useSession } from "../../lib/auth/store";

const SEARCH_DEBOUNCE_MS = 300;

export function CustomersPage() {
  const t = useT();
  const [search, setSearch] = useState("");
  const [submitted, setSubmitted] = useState("");
  const { session } = useSession();
  const navigate = useNavigate();

  useEffect(() => {
    const timer = setTimeout(
      () => setSubmitted(search.trim()),
      SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [search]);

  const query = useCustomersQuery(submitted);
  const customers = query.data?.pages.flatMap((page) => page.customers) ?? [];

  const canManageCustomers =
    session?.user.permissions?.includes("customers:write") ?? false;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-6">
      <Breadcrumbs
        items={[
          { label: t("breadcrumbs.home"), to: "/" },
          { label: t("breadcrumbs.customers") },
        ]}
      />

      <PageHeader
        title={t("customers.title")}
        description={t("customers.description")}
        actions={
          <>
            {canManageCustomers ? (
              <Button
                onClick={() => void navigate("/customers/new")}
                className="bg-primary text-white"
              >
                {t("customers.newCustomer")}
              </Button>
            ) : null}
          </>
        }
      />

      <SearchBar
        value={search}
        onChange={setSearch}
        placeholder={t("customers.search.placeholder")}
        className="max-w-md"
        aria-label={t("customers.searchAria")}
      />

      {query.isLoading ? (
        <Skeleton className="h-40 rounded-lg bg-surface shadow-sm" />
      ) : query.isError ? (
        <ErrorState
          error={query.error}
          onRetry={() => void query.refetch()}
          aria-label={t("customers.errorAria")}
        />
      ) : customers.length === 0 ? (
        <EmptyState
          icon={<svg
            width="48"
            height="48"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            className="mx-auto mb-4 text-ink-300"
          >
            <path d="M21 2l-2 2-2-2-2 2-2-2-2 2-2 2M9 3v9m0 9h6m-6-3h6m2-6v-9M5 21h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2z" />
          </svg>}
          title={t("customers.emptyTitle")}
          description={t("customers.emptyDescription")}
          aria-label={t("customers.emptyAria")}
        />
      ) : (
        <div className="flex flex-col gap-4">
          <CustomersTable customers={customers} />
          {query.hasNextPage ? (
            <div className="flex justify-center">
              <Button
                variant="ghost"
                loading={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
                aria-label={t("customers.loadMoreAria")}
              >
                {t("customers.loadMore")}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

function CustomersTable({ customers }: { customers: CustomerRecord[] }) {
  const t = useT();
  const navigate = useNavigate();
  const { session } = useSession();
  const canManageCustomers =
    session?.user.permissions?.includes("customers:write") ?? false;
  return (
    <div className="overflow-x-auto rounded-lg bg-surface shadow-sm">
      <Table ariaLabel={t("customers.ariaLabel")} zebra>
        <THead>
          <tr>
            <TH>{t("customers.col.name")}</TH>
            <TH>{t("customers.col.phone")}</TH>
            <TH>{t("customers.col.email")}</TH>
            <TH>{t("customers.col.created")}</TH>
            <TH>{t("customers.col.actions")}</TH>
          </tr>
        </THead>
        <tbody>
          {customers.map((customer) => (
            <TR
              key={customer.id}
              className="border-b border-ink-200 last:border-0 hover:bg-muted/50 transition-colors"
            >
              <TD>
                <Link
                  to={`/customers/${customer.id}`}
                  className="font-medium text-primary hover:underline"
                  aria-label={t("customers.openDetail", {
                    name: customer.fullName ?? "Unknown",
                  })}
                >
                  {customer.fullName ?? t("customers.noName")}
                </Link>
              </TD>
              <TD className="font-mono text-caption text-ink-600" dir="ltr">
                {customer.phone}
              </TD>
              <TD dir="ltr" className={customer.email ? "" : "text-ink-400"}>
                {customer.email ?? t("customers.noEmail")}
              </TD>
              <TD className="text-ink-600">{formatDate(customer.createdAt)}</TD>
              <TD className="text-caption">
                {canManageCustomers ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="flex items-center gap-1"
                    onClick={() => void navigate(`/customers/${customer.id}/edit`)}
                    aria-label={t("customers.edit", { name: customer.fullName ?? "" })}
                  >
                    {t("customers.edit")}
                  </Button>
                ) : (
                  <span className="text-ink-300 text-caption">—</span>
                )}
              </TD>
            </TR>
          ))}
        </tbody>
      </Table>
    </div>
  );
}