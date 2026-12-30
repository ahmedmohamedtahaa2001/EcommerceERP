import type { TagTone } from "../../components/ui";
import { apiFetch } from "./client";

/** Mirrors apps/api/src/contexts/sales/orders/tag-service.ts. */
export interface OrderTag {
  id: string;
  name: string;
  tone: TagTone;
  archived: boolean;
  orders: number;
}

export interface OrderView {
  id: string;
  name: string;
  query: string;
  shared: boolean;
  mine: boolean;
  owner: string | null;
}

export const listOrderTags = () => apiFetch<{ tags: OrderTag[] }>("/v1/order-tags");
export const tagsOfOrder = (orderId: string) => apiFetch<{ tags: OrderTag[] }>(`/v1/orders/${encodeURIComponent(orderId)}/tags`);
export const createOrderTag = (name: string, tone: TagTone) => apiFetch<OrderTag>("/v1/order-tags", { method: "POST", body: { name, tone } });
export const changeOrderTag = (id: string, body: { name?: string; tone?: TagTone; archived?: boolean }) =>
  apiFetch<OrderTag>(`/v1/order-tags/${encodeURIComponent(id)}`, { method: "PATCH", body });
export const tagOrders = (orderIds: readonly string[], change: { add?: string[]; remove?: string[] }) =>
  apiFetch<{ changed: number; missing: number }>("/v1/orders/tags", { method: "POST", body: { orderIds, ...change } });
export const listOrderViews = () => apiFetch<{ views: OrderView[] }>("/v1/order-views");
export const saveOrderView = (body: { name: string; query: string; shared: boolean }) =>
  apiFetch<OrderView>("/v1/order-views", { method: "POST", body });
export const deleteOrderView = (id: string) => apiFetch<{ deleted: true }>(`/v1/order-views/${encodeURIComponent(id)}`, { method: "DELETE" });
