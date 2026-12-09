import { useT } from "../../lib/i18n";
import { formatNumber } from "../../lib/format";
import { SearchBar, Select, type SelectOption } from "../../components/ui";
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
}: OrdersFiltersProps) {
  const t = useT();

  const channelOptions: readonly SelectOption[] = [
    { value: "", label: t("orders.filter.all") },
    ...CHANNELS.map((value) => ({
      value,
      label: t(`orders.channel.${value}`),
    })),
  ];

  const stageStatuses = stage === "" ? [] : (ORDER_STAGES.find((s) => s.id === stage)?.statuses ?? []);
  const count = (n: number | undefined) => (counts ? formatNumber(n ?? 0) : "…");

  return (
    <div className="flex flex-col gap-3">
      <div
        role="tablist"
        aria-label={t("orders.filter.status")}
        className="scroll-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-1"
      >
        {[{ id: "" as const, color: "var(--flora-ink-900)" }, ...ORDER_STAGES].map((s) => {
          const selected = stage === s.id;
          const n = s.id === "" ? counts?.total : counts?.byStage[s.id];
          return (
            <button
              key={s.id || "all"}
              role="tab"
              type="button"
              aria-selected={selected}
              onClick={() => onStageChange(s.id)}
              className={`flex min-w-[7.5rem] shrink-0 flex-col items-start rounded-lg border px-3 py-2 text-start transition-all ${
                selected
                  ? "border-primary bg-primary-lightest/60 shadow-sm"
                  : "border-transparent bg-surface shadow-sm hover:shadow-md"
              }`}
            >
              <span className="flex items-center gap-1.5 text-caption font-semibold text-ink-600">
                <span className="h-2 w-2 rounded-full" style={{ background: s.color }} aria-hidden="true" />
                {s.id === "" ? t("orders.filter.all") : t(`orders.stage.${s.id}`)}
              </span>
              <span className="text-heading6 font-bold text-ink-900 tabular-nums">{count(n)}</span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <SearchBar
          className="w-full max-w-sm"
          value={query}
          onChange={onQueryChange}
          placeholder={t("orders.searchPlaceholder")}
          label={t("orders.searchPlaceholder")}
        />
        <div className="w-40">
          <Select
            label={t("orders.filter.channel")}
            options={channelOptions}
            value={channel}
            onChange={(event) => onChannelChange(event.target.value)}
          />
        </div>
        {stageStatuses.length > 1 ? (
          <div role="group" aria-label={t("orders.filter.status")} className="flex flex-wrap gap-1.5 pb-1">
            {(["", ...stageStatuses] as const).map((value) => {
              const selected = status === value;
              const n = value === "" ? counts?.byStage[stage as OrderStageId] : counts?.byStatus[value];
              if (value !== "" && !selected && (n ?? 0) === 0) return null;
              return (
                <button
                  key={value || "all"}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onStatusChange(value)}
                  className={`min-h-8 whitespace-nowrap rounded-pill border px-3 text-caption font-semibold transition-colors ${
                    selected
                      ? "border-primary bg-primary text-white"
                      : "border-ink-300 bg-surface text-ink-700 hover:bg-ink-100"
                  }`}
                >
                  {value === "" ? t("orders.filter.all") : t(`orderStatus.${value}`)}
                  <span className={`ms-1.5 tabular-nums ${selected ? "text-white/80" : "text-ink-500"}`}>{count(n)}</span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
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
