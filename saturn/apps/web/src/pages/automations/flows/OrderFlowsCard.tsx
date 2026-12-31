import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import { Card } from "../../../components/ui";
import { listFlowRuns } from "../../../lib/api/flows";
import { formatRelative } from "../../../lib/format";
import { useT } from "../../../lib/i18n";
import { RunState } from "./RunsTab";

/** What automation did with this order. Nothing is shown when it did nothing. */
export function OrderFlowsCard({ orderId }: { orderId: string }) {
  const t = useT();
  const runs = useQuery({ queryKey: ["flow-runs", "order", orderId], queryFn: () => listFlowRuns({ orderId }) });
  if (!runs.data?.runs.length) return null;
  return (
    <Card className="p-6">
      <h2 className="text-subtitle2 font-semibold text-ink-900">{t("fl.order.title")}</h2>
      <ul className="mt-3 divide-y divide-ink-200">
        {runs.data.runs.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-3 py-2.5">
            <span className="min-w-0"><Link to={`/automations/runs/${r.id}`} className="font-medium text-primary hover:underline" dir="auto">{r.flowName}</Link><span className="block text-caption text-ink-600">{formatRelative(r.startedAt)}</span></span>
            <span className="text-end"><RunState run={r} /></span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
