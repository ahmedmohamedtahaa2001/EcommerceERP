import type { ReactNode } from "react";

import { useT } from "../../lib/i18n";
import { formatNumber } from "../../lib/format";
import { HUE, SearchBar, Select, type SelectOption } from "../../components/ui";
import { ORDER_STAGES, type OrderStageId } from "../../lib/orders/stages";

export interface OrdersFiltersProps {
  stage: OrderStageId | "";
  onStageChange: (stage: OrderStageId | "") => void;
  /** Orders per status and per stage (all orders, before filters). */
  counts: { total: number; byStatus: Record<string, number>; byStage: Record<OrderStageId, number> } | null;
  status: string;
  query: string;
  channel: string;
  onStatusChange: (status: string) => void;
  onQueryChange: (query: string) => void;
  onChannelChange: (channel: string) => void;
  /** More controls on the toolbar row ("More filters" and its chips). */
  extra?: ReactNode;
}

/**
 * Filter bar for the orders list: search, channel select, and the 12-state
 * status chips (UI_PLAN §4 vocabulary). URL-param state is owned by the
 * container.
 */
export function OrdersFilters({
  stage,
  onStageChange,
  counts,
  status,
  query,
  channel,
  onStatusChange,
  onQueryChange,
  onChannelChange,
  extra,
}: OrdersFiltersProps) {
  const t = useT();
  // Status chips take the colour of the stage they belong to.
  const chipHue = HUE[ORDER_STAGES.find((s) => s.id === stage)?.hue ?? "green"];

  const channelOptions: readonly SelectOption[] = [
    { value: "", label: t("orders.filter.allChannels") },
    ...CHANNELS.map((value) => ({
      value,
      label: t(`orders.channel.${value}`),
    })),
  ];

  const stageStatuses = stage === "" ? [] : (ORDER_STAGES.find((s) => s.id === stage)?.statuses ?? []);
  const count = (n: number | undefined) => (counts ? formatNumber(n ?? 0) : "…");

  return (
    <div className="flex flex-col">
      <div
        role="tablist"
        aria-label={t("orders.filter.status")}
        className="scroll-thin flex gap-1 overflow-x-auto border-b border-ink-200"
      >
        {[{ id: "" as const, color: "rgb(var(--color-ink-500))", hue: "green" as const }, ...ORDER_STAGES].map((s) => {
          const selected = stage === s.id;
          const hue = HUE[s.hue];
          const n = s.id === "" ? counts?.total : counts?.byStage[s.id];
          return (
            <button
              key={s.id || "all"}
              role="tab"
              type="button"
              aria-selected={selected}
              data-ripple=""
              onClick={() => onStageChange(s.id)}
              className={`-mb-px flex shrink-0 items-center gap-2 whitespace-nowrap rounded-t-md border-b-[3px] px-3 py-2.5 text-body2 font-medium transition-colors duration-200 ${
                selected
                  ? `${hue.border} ${hue.tint} text-ink-900`
                  : "border-transparent text-ink-600 hover:border-ink-300 hover:bg-ink-100/60 hover:text-ink-900"
              }`}
            >
              {s.id === "" ? null : (
                <span className="h-2 w-2 rounded-full" style={{ background: s.color }} aria-hidden="true" />
              )}
              {s.id === "" ? t("orders.filter.all") : t(`orders.stage.${s.id}`)}
              <span
                className={`rounded-sm px-1.5 text-caption font-medium tabular-nums ${
                  selected ? `bg-surface ${hue.text}` : "bg-ink-100 text-ink-600"
                }`}
              >
                {count(n)}
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-3">
        <SearchBar
          className="w-full sm:w-80"
          value={query}
          onChange={onQueryChange}
          placeholder={t("orders.searchPlaceholder")}
          label={t("orders.searchPlaceholder")}
        />
        <div className="w-full sm:w-44">
          <Select
            label={t("orders.filter.channel")}
            hideLabel
            options={channelOptions}
            value={channel}
            onChange={(event) => onChannelChange(event.target.value)}
          />
        </div>
        {extra}
      </div>

      {stageStatuses.length > 1 ? (
        <div role="group" aria-label={t("orders.filter.status")} className="flex flex-wrap gap-1.5 pt-3">
          {(["", ...stageStatuses] as const).map((value) => {
            const selected = status === value;
            const n = value === "" ? counts?.byStage[stage as OrderStageId] : counts?.byStatus[value];
            if (value !== "" && !selected && (n ?? 0) === 0) return null;
            return (
              <button
                key={value || "all"}
                type="button"
                aria-pressed={selected}
                data-ripple=""
                onClick={() => onStatusChange(value)}
                className={`inline-flex h-8 items-center whitespace-nowrap rounded-pill border px-3 text-small font-medium transition-colors ${
                  selected
                    ? `${chipHue.border} ${chipHue.tint} ${chipHue.text}`
                    : "border-ink-200 bg-surface text-ink-700 hover:border-ink-300 hover:bg-ink-100"
                }`}
              >
                {value === "" ? t("orders.filter.all") : t(`orderStatus.${value}`)}
                <span className={`ms-1.5 tabular-nums ${selected ? "opacity-80" : "text-ink-500"}`}>{count(n)}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

const CHANNELS = [
  "manual",
  "shopify",
  "web",
  "mobile_app",
  "whatsapp",
  "retail",
] as const;
