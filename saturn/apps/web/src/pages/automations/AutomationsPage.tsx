import { useSearchParams } from "react-router-dom";

import { PageHeader, Tabs } from "../../components/ui";
import { useCan } from "../../lib/auth/use-can";
import { useT } from "../../lib/i18n";
import { EventsTab } from "./flows/EventsTab";
import { FlowsTab } from "./flows/FlowsTab";
import { OffersTab } from "./flows/OffersTab";
import { RunsTab } from "./flows/RunsTab";
import { TagRulesTab } from "./flows/TagRulesTab";
import { CartsTab } from "./carts/CartsTab";
import { RulesTab } from "./RulesTab";
import { RecipesTab } from "./RecipesTab";

const TABS = ["flows", "running", "log", "events", "offers", "tags", "messages", "carts", "rules"] as const;

/** Everything SATURN does by itself, and what it did. */
export function AutomationsPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const canManage = useCan("settings:write");
  const tabs = TABS.filter((x) => (x !== "messages" && x !== "rules") || canManage);
  const tab = tabs.find((x) => x === params.get("tab")) ?? "flows";
  return (
    <div className="space-y-5">
      <PageHeader title={t("fl.title")} description={t("fl.description")} />
      <Tabs label={t("fl.title")} value={tab} onChange={(id) => setParams(id === "flows" ? {} : { tab: id })} items={tabs.map((id) => ({ id, label: t(`fl.tab.${id}`) }))}>
        {tab === "flows" ? <FlowsTab canManage={canManage} />
          : tab === "running" ? <RunsTab key="running" active />
          : tab === "log" ? <RunsTab key={`log ${params.get("flow") ?? ""} ${params.get("view") ?? ""}`} flowId={params.get("flow") ?? undefined} view={params.get("view") ?? undefined} />
          : tab === "events" ? <EventsTab />
          : tab === "offers" ? <OffersTab canManage={canManage} />
          : tab === "tags" ? <TagRulesTab canManage={canManage} />
          : tab === "carts" ? <CartsTab canManage={canManage} />
          : tab === "rules" ? <RulesTab />
          : <RecipesTab />}
      </Tabs>
    </div>
  );
}
