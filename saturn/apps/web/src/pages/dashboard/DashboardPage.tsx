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
import { OrdersByStage, PERIODS, SalesOverview, type Period } from "./SalesOverview";
import { WorkHome } from "./WorkHome";
import { useWorkspace } from "../../lib/workspace/useWorkspace";
import { PlusIcon } from "../../layout/icons";

/**
 * The owner's home (`/`). Read top to bottom it answers, in order:
 * 1. What needs me? — one attention list, only items that are waiting.
 * 2. How are sales? — four figures for the chosen period, each against the
 *    previous period, then the daily trend and the best sellers.
 * 3. Where do orders stand? — every order by stage, each stage a link.
 * 4. Open problems on orders (only when there are some), and the store
 *    setup checklist (only while unfinished).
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

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow={today}
        title={greeting}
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

      {canReadOrders ? <AttentionList canSeeSupport={canSeeSupport} /> : null}

      {canReadReports ? <SalesOverview days={days} /> : null}

      {canReadOrders ? <OrdersByStage /> : null}

      {canReadOrders && exceptions.length > 0 ? (
        <AttentionPanel
          exceptions={exceptions}
          isLoading={openExceptions.isLoading}
          isError={openExceptions.isError}
          error={openExceptions.error}
          onRetry={() => void openExceptions.refetch()}
        />
      ) : null}

      {canSetup ? <SetupChecklist /> : null}
    </div>
  );
}
