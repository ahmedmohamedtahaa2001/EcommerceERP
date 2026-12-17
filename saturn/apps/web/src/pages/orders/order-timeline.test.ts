import { describe, expect, it } from "vitest";

import type { OrderEvent } from "../../lib/api/orders";
import { en } from "../../lib/i18n/en";
import { activeCustomerFilters, EMPTY_CUSTOMER_FILTERS, toCustomerFilters } from "../customers/CustomerFiltersPanel";
import { dict as customersI18n } from "../customers/i18n";
import { activeProductFilters, EMPTY_PRODUCT_FILTERS } from "../products/ProductFiltersPanel";
import { dict as productsI18n } from "../products/i18n";
import { dict as ordersI18n } from "./i18n";
import { reachedSteps } from "./OrderProgress";
import { activeMoreFilterChips, MORE_FILTER_KEYS, type MoreFilterValues } from "./OrdersMoreFilters";
import { eventSourceLabel, timelineEntries } from "./order-timeline";

const words: Record<string, string> = {
  ...en,
  ...ordersI18n.en,
  ...productsI18n.en,
  ...customersI18n.en,
};
/** English translate that fails loudly on a missing key. */
function t(key: string, params?: Record<string, string | number>): string {
  const text = words[key];
  if (text === undefined) throw new Error(`missing i18n key ${key}`);
  return text.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`));
}

let next = 0;
function event(fields: Partial<OrderEvent>): OrderEvent {
  next += 1;
  return {
    id: `e${next}`,
    eventType: "status_changed",
    fromStatus: null,
    toStatus: null,
    note: null,
    actorType: null,
    source: "system",
    implied: false,
    createdAt: `2026-12-01T10:0${next % 10}:00Z`,
    ...fields,
  };
}

describe("order timeline", () => {
  it("says where the order came from: placed in Shopify vs created in SATURN", () => {
    const shopify = timelineEntries([event({ toStatus: "pending", source: "shopify" })], t);
    const local = timelineEntries([event({ toStatus: "pending", source: "system" })], t);
    expect(shopify[0]!.title).not.toBe(local[0]!.title);
    expect(shopify[0]!.title).toBe(t("orders.timeline.placedInShopify"));
    expect(local[0]!.title).toBe(t("orders.timeline.created"));
  });

  it("folds the steps the courier's report walked through into the real one, at the courier's time", () => {
    const entries = timelineEntries(
      [
        event({ toStatus: "pending", source: "shopify" }),
        event({ fromStatus: "pending", toStatus: "confirmed", source: "carrier", implied: true, note: "Bosta: Picked up" }),
        event({ fromStatus: "confirmed", toStatus: "allocated", source: "carrier", implied: true, note: "Bosta: Picked up" }),
        event({
          fromStatus: "allocated",
          toStatus: "shipped",
          source: "carrier",
          note: "Bosta: Picked up",
          createdAt: "2026-11-20T08:00:00Z",
        }),
      ],
      t,
    );
    expect(entries).toHaveLength(2);
    expect(entries[1]!.title).toBe(t("orderStatus.shipped"));
    expect(entries[1]!.at).toBe("2026-11-20T08:00:00Z");
    expect(entries[1]!.by).toBe(t("orders.timeline.by.bosta"));
    expect(entries[1]!.passedThrough).toEqual([t("orderStatus.confirmed"), t("orderStatus.allocated")]);
  });

  it("names who did it: a person by name, an API key, Shopify, the customer", () => {
    expect(eventSourceLabel(event({ actorType: "user", actorName: "Sara", source: "user" }), t)).toContain("Sara");
    expect(eventSourceLabel(event({ actorType: "user", actorName: null, source: "user" }), t)).toBe(
      t("orders.timeline.by.someone"),
    );
    expect(eventSourceLabel(event({ actorType: "api_key", source: "api_key" }), t)).toBe(t("orders.timeline.by.api_key"));
    expect(eventSourceLabel(event({ source: "shopify" }), t)).toBe(t("orders.timeline.by.shopify"));
    expect(eventSourceLabel(event({ source: "customer" }), t)).toBe(t("orders.timeline.by.customer"));
  });

  it("notes are their own entries, titled as notes", () => {
    const entries = timelineEntries([event({ eventType: "note", note: "Call first", actorType: "user", actorName: "Ali" })], t);
    expect(entries[0]).toMatchObject({ title: t("orders.timeline.note"), note: "Call first" });
  });

  it("the progress bar never ticks a step that was only passed through", () => {
    const reached = reachedSteps([
      { toStatus: "pending" },
      { toStatus: "confirmed", implied: true },
      { toStatus: "shipped" },
    ]);
    expect(reached.has("confirmed")).toBe(false);
    expect([...reached].length).toBeGreaterThan(0);
  });
});

describe("active filter chips", () => {
  it("orders: one chip per filter set, with its value in words", () => {
    const values = Object.fromEntries(MORE_FILTER_KEYS.map((k) => [k, ""])) as MoreFilterValues;
    const chips = activeMoreFilterChips({ ...values, fin: "partially_refunded", courier: "bosta", notes: "yes", gov: "EG-C" }, t, () => "Cairo");
    expect(chips.map((c) => c.key)).toEqual(["gov", "fin", "courier", "notes"]);
    expect(chips.find((c) => c.key === "gov")!.value).toBe("Cairo");
    expect(chips.every((c) => c.value !== "" && !c.value.startsWith("orders."))).toBe(true);
  });

  it("products: sale and variants read as words; empty filters show no chip", () => {
    expect(activeProductFilters(EMPTY_PRODUCT_FILTERS, t)).toEqual([]);
    const chips = activeProductFilters({ ...EMPTY_PRODUCT_FILTERS, sale: "on", variants: "multiple", minUnits: "5" }, t);
    expect(chips.map((c) => [c.key, c.value])).toEqual([
      ["sale", t("products.filter.saleOn")],
      ["variants", t("products.filter.variantsMultiple")],
      ["minUnits", "5"],
    ]);
  });

  it("customers: chips and the API filters agree, and unreadable numbers are not sent", () => {
    const values = { ...EMPTY_CUSTOMER_FILTERS, history: "refunded", minAvg: "500", maxOrders: "abc", firstFrom: "2026-11-01" };
    expect(activeCustomerFilters(values, t, (c) => c).map((c) => c.key)).toEqual(["maxOrders", "minAvg", "firstFrom", "history"]);
    const api = toCustomerFilters(values);
    expect(api).toMatchObject({ has: "refunded", minAvgMinor: 50000, maxOrders: undefined });
    expect(api.firstOrderSince).toMatch(/^2026-1[01]-/);
  });
});
