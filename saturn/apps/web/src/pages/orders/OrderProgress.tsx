import { useT } from "../../lib/i18n";

/** The happy path an order walks, each step covering several statuses. */
export const PROGRESS_STEPS = [
  { id: "placed", statuses: ["pending", "validated", "on_hold"] },
  { id: "confirmed", statuses: ["confirmed", "allocated"] },
  { id: "packed", statuses: ["picking", "label_created"] },
  { id: "shipped", statuses: ["carrier_accepted", "shipped", "out_for_delivery"] },
  { id: "delivered", statuses: ["delivered", "closed"] },
] as const;

/** Index of the step the status belongs to, or -1 when it left the path. Pure. */
export function progressIndex(status: string): number {
  return PROGRESS_STEPS.findIndex((step) => (step.statuses as readonly string[]).includes(status));
}

/**
 * Steps the order really passed through, from its timeline. A step the order
 * jumped over (an order fulfilled in Shopify goes straight from placed to
 * shipped) is not in the set. Pure.
 */
export function reachedSteps(
  events: ReadonlyArray<{ toStatus: string | null; implied?: boolean | undefined }>,
): Set<string> {
  const reached = new Set<string>();
  for (const { toStatus: status, implied } of events) {
    // A step only walked through for the courier's report was never done.
    if (status === null || implied) continue;
    const index = progressIndex(status);
    if (index !== -1) reached.add(PROGRESS_STEPS[index]!.id);
  }
  return reached;
}

/**
 * Where the order stands on its way to the customer. Cancelled and returned
 * orders show a single line instead, since they left the path.
 */
export function OrderProgress({
  status,
  visited,
}: {
  status: string;
  /** From `reachedSteps`; absent (timeline loading or unavailable): past steps are neither ticked nor marked. */
  visited?: Set<string>;
}) {
  const t = useT();
  const current = progressIndex(status);
  if (current === -1) {
    return (
      <div
        role="status"
        className="rounded-lg border border-alert/30 bg-alert-light/40 px-4 py-3 text-body2 font-semibold text-alert-dark"
      >
        {t("orders.progress.offPath", { status: t(`orderStatus.${status}`) })}
      </div>
    );
  }
  const held = status === "on_hold";
  return (
    <ol
      aria-label={t("orders.progress.aria")}
      className="flex items-start rounded-lg bg-surface px-4 py-4 shadow-sm"
    >
      {PROGRESS_STEPS.map((step, index) => {
        const passed = index < current || (index === current && step.id === "delivered");
        // Ticked only when the timeline shows the order really went through
        // it; a past step it never went through says so.
        const skipped = passed && index < current && visited !== undefined && !visited.has(step.id);
        const done = passed && !skipped && (visited === undefined ? false : visited.has(step.id) || index === current);
        const active = index === current && !passed;
        return (
          <li
            key={step.id}
            aria-current={active ? "step" : undefined}
            className="relative flex flex-1 flex-col items-center gap-1.5 text-center"
          >
            {index > 0 ? (
              <span
                aria-hidden="true"
                className={`absolute top-3.5 h-0.5 w-[calc(100%-2rem)] -translate-y-1/2 ${
                  index <= current ? "bg-primary" : "bg-ink-200"
                }`}
                style={{ insetInlineEnd: "calc(50% + 1rem)" }}
              />
            ) : null}
            <span
              className={`relative z-[1] flex h-7 w-7 items-center justify-center rounded-full text-caption font-bold ring-4 ring-surface ${
                done
                  ? "bg-primary text-on-accent"
                  : active
                    ? held
                      ? "bg-warning text-ink-900"
                      : "bg-primary-lightest text-primary ring-primary/30"
                    : "bg-ink-100 text-ink-500"
              }`}
            >
              {skipped ? (
                "–"
              ) : done ? (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
                  <path d="m5 12 5 5L20 7" />
                </svg>
              ) : (
                index + 1
              )}
            </span>
            <span className={`text-caption font-semibold ${active || done ? "text-ink-900" : "text-ink-500"}`}>
              {t(`orders.progress.${step.id}`)}
            </span>
            {skipped ? (
              <span className="text-[11px] text-ink-500">{t("orders.progress.skipped")}</span>
            ) : null}
            {active ? (
              <span className={`text-[11px] ${held ? "font-semibold text-warning-dark" : "text-ink-500"}`}>
                {t(`orderStatus.${status}`)}
              </span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
