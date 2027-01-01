import { useSearchParams } from "react-router-dom";

import { PageHeader, Tabs } from "../../../components/ui";
import { useT } from "../../../lib/i18n";
import { EventsTab } from "./EventsTab";
import { RunsTab } from "./RunsTab";

const TABS = ["log", "running", "events"] as const;

/** What automation did, for people who work on orders but don't make flows. */
export function RunsPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((x) => x === params.get("tab")) ?? "log";
  return (
    <div className="space-y-5">
      <PageHeader title={t("fl.runs.title")} description={t("fl.runs.description")} />
      <Tabs label={t("fl.runs.title")} value={tab} onChange={(id) => setParams(id === "log" ? {} : { tab: id })} items={TABS.map((id) => ({ id, label: t(`fl.tab.${id}`) }))}>
        {tab === "events" ? <EventsTab /> : tab === "running" ? <RunsTab key="running" active /> : <RunsTab key={`log ${params.get("view") ?? ""}`} view={params.get("view") ?? undefined} />}
      </Tabs>
    </div>
  );
}
