import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { useT } from "../../lib/i18n";
import { listExceptions } from "../../lib/api/orders";
import { Button, PageHeader } from "../../components/ui";
import { useSession } from "../../lib/auth/store";
import { DashboardKpis } from "./DashboardKpis";
import { AttentionPanel } from "./AttentionPanel";
import { NeedsYouNow, SetupChecklist } from "./NeedsYouNow";
import { TodayPanel } from "./TodayPanel";
import { SalesOverview } from "./SalesOverview";
import { WorkHome } from "./WorkHome";
import { useWorkspace } from "../../lib/workspace/useWorkspace";

/**
 * Dashboard (`/`, UI_PLAN §7): KPI row, open-exceptions attention panel,
 * and quick actions. Only KPIs backed by real endpoints show numbers;
 * everything else is an explicit "coming soon" tile.
 */
export function DashboardPage() {
  const t = useT();
  const navigate = useNavigate();
  const { session } = useSession();
  const workspace = useWorkspace();
  const canCreateOrder =
    session?.user.permissions?.includes("orders:write") ?? false;
  const canSetup = session?.user.permissions?.includes("settings:write") ?? false;
  const canReadOrders = session?.user.permissions?.includes("orders:read") ?? false;
  const canReadReports = session?.user.permissions?.includes("reports:read") ?? false;
  const hour = new Date().getHours();
  const greeting = t(hour < 12 ? "dashboard.greeting.morning" : hour < 18 ? "dashboard.greeting.afternoon" : "dashboard.greeting.evening", {
    name: session?.user.fullName?.split(" ")[0] ?? "",
  });

  const openExceptions = useQuery({
    queryKey: ["exceptions", "open"],
    queryFn: () => listExceptions({ status: "open" }),
    // The API refuses this without orders:read; don't ask for it, and don't
    // show a red error to someone who was never meant to see it.
    enabled: canReadOrders && workspace.home === "business",
  });


  // Roles that work from a few screens get their own home (lib/workspace).
  if (workspace.home === "work") {
    return <WorkHome greeting={greeting} workspace={workspace} />;
  }
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={greeting}
        description={t("dashboard.description")}
        actions={
          <>
            {canCreateOrder ? (
              <Button onClick={() => void navigate("/orders/new")}>
                {t("dashboard.quick.createOrder")}
              </Button>
            ) : null}
            {canReadOrders ? (
              <Button variant="outlined" onClick={() => void navigate("/orders")}>
                {t("dashboard.quick.goToOrders")}
              </Button>
            ) : null}
          </>
        }
      />

      {canSetup ? <SetupChecklist /> : null}
      {canReadOrders ? <TodayPanel /> : null}
      {canReadOrders ? <NeedsYouNow /> : null}
      {canReadReports ? <SalesOverview canSeeOrders={canReadOrders} /> : null}

      <DashboardKpis
        withoutQueues={canReadOrders}
        openExceptions={openExceptions.data?.exceptions.length}
        isLoading={openExceptions.isLoading}
      />

      {canReadOrders ? (
        <AttentionPanel
          exceptions={openExceptions.data?.exceptions}
          isLoading={openExceptions.isLoading}
          isError={openExceptions.isError}
          error={openExceptions.error}
          onRetry={() => void openExceptions.refetch()}
        />
      ) : null}
    </div>
  );
}
