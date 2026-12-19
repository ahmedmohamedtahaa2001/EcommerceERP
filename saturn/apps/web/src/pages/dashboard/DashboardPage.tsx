import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { useLocale, useT } from "../../lib/i18n";
import { formatNumber } from "../../lib/format";
import { listExceptions } from "../../lib/api/orders";
import { Button, PageHeader, Segmented } from "../../components/ui";
import { useSession } from "../../lib/auth/store";
import { AttentionPanel } from "./AttentionPanel";
import { AttentionList } from "./AttentionList";
import { SetupChecklist } from "./NeedsYouNow";
import { PERIODS, type Period } from "./SalesOverview";
import { SalesHero, TopProductsPanel } from "./SalesHero";
import { LatestOrders, OrdersPipeline, QuickActions } from "./DashboardPanels";
import { WorkHome } from "./WorkHome";
import { useWorkspace } from "../../lib/workspace/useWorkspace";
import { PlusIcon } from "../../layout/icons";

/**
 * The owner's home (`/`), composed on a 12-column grid:
 * - Focal point: the sales hero (revenue for the period as one big figure and
 *   the period drawn over the previous one), with three supporting figures.
 * - Beside it, the operations rail: only what is waiting, most urgent first.
 * - Then where orders stand (pipeline) and what sells (top products).
 * - Then the latest orders and shortcuts to the daily jobs.
 * Every number comes from an existing endpoint; nothing is estimated.
 */
export function DashboardPage() {
  const t = useT();
  const { locale } = useLocale();
  const navigate = useNavigate();
  const { session } = useSession();
  const workspace = useWorkspace();
  const [days, setDays] = useState<Period>(30);
  const permissions = session?.user.permissions ?? [];
  const canCreateOrder = permissions.includes("orders:write");
  const canSetup = permissions.includes("settings:write");
  const canReadOrders = permissions.includes("orders:read");
  const canReadReports = permissions.includes("reports:read");
  const canSeeSupport = permissions.includes("support:read");
  const hour = new Date().getHours();
  const greeting = t(hour < 12 ? "dashboard.greeting.morning" : hour < 18 ? "dashboard.greeting.afternoon" : "dashboard.greeting.evening", {
    name: session?.user.fullName?.split(" ")[0] ?? "",
  });
  const today = new Intl.DateTimeFormat(locale === "ar" ? "ar-EG" : "en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date());

  const openExceptions = useQuery({
    queryKey: ["exceptions", "open"],
    queryFn: () => listExceptions({ status: "open" }),
    // The API refuses this without orders:read; don't ask for it.
    enabled: canReadOrders && workspace.home === "business",
  });

  // Roles that work from a few screens get their own home (lib/workspace).
  if (workspace.home === "work") {
    return <WorkHome greeting={greeting} workspace={workspace} />;
  }
  const exceptions = openExceptions.data?.exceptions ?? [];
  const showExceptions = canReadOrders && exceptions.length > 0;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow={today}
        title={greeting}
        className="rise"
        actions={
          <>
            {canReadReports ? (
              <Segmented
                ariaLabel={t("dashboard.period.label")}
                options={PERIODS.map((value) => ({ value, label: t("dashboard.sales.days", { days: formatNumber(value) }) }))}
                value={days}
                onChange={setDays}
              />
            ) : null}
            {canCreateOrder ? (
              <Button startIcon={<PlusIcon size={16} />} onClick={() => void navigate("/orders/new")}>
                {t("dashboard.quick.createOrder")}
              </Button>
            ) : null}
          </>
        }
      />

      <div className="grid grid-cols-12 gap-5">
        {canReadReports ? (
          <div className={`col-span-12 flex min-w-0 flex-col ${canReadOrders ? "xl:col-span-8" : ""}`}>
            <SalesHero days={days} />
          </div>
        ) : null}
        {canReadOrders ? (
          <AttentionList
            canSeeSupport={canSeeSupport}
            className={`rise col-span-12 min-w-0 ${canReadReports ? "xl:col-span-4" : ""}`}
          />
        ) : null}

        {canReadOrders ? <OrdersPipeline className={`rise col-span-12 min-w-0 ${canReadReports ? "lg:col-span-7" : ""}`} /> : null}
        {canReadReports ? <TopProductsPanel days={days} className={`rise col-span-12 min-w-0 ${canReadOrders ? "lg:col-span-5" : ""}`} /> : null}

        {/* Open exceptions sit beside the latest orders, so no card spans the
            full width half-empty; the shortcuts then become one row of tiles. */}
        {canReadOrders ? <LatestOrders className="rise col-span-12 min-w-0 xl:col-span-8" /> : null}
        {showExceptions ? (
          <div className="rise col-span-12 flex min-w-0 xl:col-span-4">
            <AttentionPanel
              exceptions={exceptions}
              isLoading={openExceptions.isLoading}
              isError={openExceptions.isError}
              error={openExceptions.error}
              onRetry={() => void openExceptions.refetch()}
            />
          </div>
        ) : null}
        <QuickActions
          permissions={permissions}
          layout={showExceptions || !canReadOrders ? "row" : "column"}
          className={`rise col-span-12 min-w-0 ${showExceptions || !canReadOrders ? "" : "xl:col-span-4"}`}
        />

        {canSetup ? (
          <div className="col-span-12 min-w-0">
            <SetupChecklist />
          </div>
        ) : null}
      </div>
    </div>
  );
}
