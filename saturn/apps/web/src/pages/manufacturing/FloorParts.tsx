import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import { Card, Tag, type TagTone } from "../../components/ui";
import { getWipBoard, type BundleStatus, type FloorBundle } from "../../lib/api/manufacturing";
import { formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";

const BUNDLE_TONES: Record<BundleStatus, TagTone> = {
  cut: "neutral",
  in_progress: "primary",
  rework: "warning",
  hold: "warning",
  split: "neutral",
  done: "success",
  scrapped: "alert",
  cancelled: "neutral",
};

export function BundleStatusTag({ status }: { status: BundleStatus }) {
  const t = useT();
  return <Tag tone={BUNDLE_TONES[status]}>{t(`mfg.bundle.status.${status}`)}</Tag>;
}

export const scanLink = (code: string) => `/manufacturing/scan?code=${encodeURIComponent(code)}`;

function BundleChips({ bundles }: { bundles: FloorBundle[] }) {
  if (bundles.length === 0) return <p className="text-caption text-ink-500">—</p>;
  return (
    <ul className="space-y-1">
      {bundles.slice(0, 12).map((b) => (
        <li key={b.id} className="flex items-baseline justify-between gap-2 text-caption">
          <Link className="font-mono text-primary hover:underline" to={scanLink(b.code)} dir="ltr">
            {b.code.split("-").slice(-2).join("-")}
          </Link>
          <span className="whitespace-nowrap">
            {b.variantTitle} × {formatNumber(b.pieces)}
          </span>
        </li>
      ))}
      {bundles.length > 12 ? <li className="text-caption text-ink-500">+{formatNumber(bundles.length - 12)}</li> : null}
    </ul>
  );
}

const sum = (bundles: FloorBundle[]) => bundles.reduce((s, b) => s + b.pieces, 0);

/**
 * Where the order's bundles are: per step, those that can come next, those
 * taken in, rework/held ones waiting for a decision, and what was done.
 */
export function WipBoard({ moId }: { moId: string }) {
  const t = useT();
  const q = useQuery({ queryKey: ["mfg-wip", moId], queryFn: () => getWipBoard(moId), refetchInterval: 30_000 });
  const steps = q.data?.steps ?? [];
  const any = steps.some((s) => s.waiting.length + s.here.length + s.parked.length + s.doneBundles > 0);
  if (q.isError || !any) return null;
  return (
    <Card className="p-0">
      <div className="px-4 pt-4">
        <h2 className="font-semibold">{t("mfg.wip.title")}</h2>
        <p className="text-caption text-ink-600">{t("mfg.wip.hint")}</p>
      </div>
      <div className="grid gap-3 overflow-x-auto p-4" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(12rem, 1fr))` }}>
        {steps.map((s) => (
          <div key={s.jobId} className="space-y-3 rounded border border-ink-200 p-3">
            <div>
              <p className="font-medium">{s.name}</p>
              <p className="text-caption text-ink-600">
                {t("mfg.wip.done", { bundles: formatNumber(s.doneBundles), pieces: formatNumber(s.donePieces) })}
              </p>
            </div>
            <div>
              <p className="text-caption font-medium">{t("mfg.wip.here", { pieces: formatNumber(sum(s.here)) })}</p>
              <BundleChips bundles={s.here} />
            </div>
            <div>
              <p className="text-caption font-medium">{t("mfg.wip.waiting", { pieces: formatNumber(sum(s.waiting)) })}</p>
              <BundleChips bundles={s.waiting} />
            </div>
            {s.parked.length > 0 ? (
              <div>
                <p className="text-caption font-medium text-warning-dark">{t("mfg.wip.parked", { pieces: formatNumber(sum(s.parked)) })}</p>
                <BundleChips bundles={s.parked} />
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </Card>
  );
}
