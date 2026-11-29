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

/**
 * Dashboard (`/`, UI_PLAN §7): KPI row, open-exceptions attention panel,
 * and quick actions. Only KPIs backed by real endpoints show numbers;
 * everything else is an explicit "coming soon" tile.
 */
export function DashboardPage() {
  const t = useT();
  const navigate = useNavigate();
  const { session } = useSession();
  const canCreateOrder =
    session?.user.permissions?.includes("orders:write") ?? false;
  const canSetup = session?.user.permissions?.includes("settings:write") ?? false;
  const canReadOrders = session?.user.permissions?.includes("orders:read") ?? false;

  const openExceptions = useQuery({
    queryKey: ["exceptions", "open"],
    queryFn: () => listExceptions({ status: "open" }),
  });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("dashboard.title")}
        description={t("dashboard.description")}
        actions={
          <>
            {canCreateOrder ? (
              <Button onClick={() => void navigate("/orders/new")}>
                {t("dashboard.quick.createOrder")}
              </Button>
            ) : null}
            <Button variant="outlined" onClick={() => void navigate("/orders")}>
              {t("dashboard.quick.goToOrders")}
            </Button>
          </>
        }
      />

      {canSetup ? <SetupChecklist /> : null}
      {canReadOrders ? <TodayPanel /> : null}
      {canReadOrders ? <NeedsYouNow /> : null}

      <DashboardKpis
        withoutQueues={canReadOrders}
        openExceptions={openExceptions.data?.exceptions.length}
        isLoading={openExceptions.isLoading}
      />

      <AttentionPanel
        exceptions={openExceptions.data?.exceptions}
        isLoading={openExceptions.isLoading}
        isError={openExceptions.isError}
        error={openExceptions.error}
        onRetry={() => void openExceptions.refetch()}
      />
    </div>
  );
}
