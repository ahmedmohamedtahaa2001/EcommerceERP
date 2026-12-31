/**
 * Whether the courier has an order's parcel, as SQL on an `orders` row.
 *
 * The order's status alone does not say so: Shopify's "fulfilled" moves an
 * order to `shipped` with no parcel SATURN knows about. Only a linked
 * shipment (a courier record with a tracking number) is evidence. A tracking
 * number saved from Shopify is a claim to check, not a shipment.
 * Design: docs/architecture/ORDER_FULFILLMENT_LIFECYCLE.md §6.
 */

const shipment = (o: string, condition: string) =>
  `exists (select 1 from shipments cs where cs.organization_id = ${o}.organization_id
      and cs.order_id = ${o}.id and nullif(btrim(cs.tracking_number), '') is not null and ${condition})`;

/** Shipment statuses in which the courier physically has the parcel. */
export const MOVING_STATUSES = [
  "carrier_accepted",
  "in_transit",
  "arrived_hub",
  "out_for_delivery",
  "delivery_exception",
] as const;
const MOVING = MOVING_STATUSES.map((s) => `'${s}'`).join(", ");

/** A shipment that still counts; one cancelled at the courier is no link. */
export const hasLinkedShipment = (o = "o") => shipment(o, "cs.status <> 'cancelled'");

/** The courier confirmed it delivered this order's parcel. */
export const courierDelivered = (o = "o") => shipment(o, "cs.status = 'delivered'");

/** The courier confirmed the parcel came back. */
export const courierReturned = (o = "o") => shipment(o, "cs.status = 'returned_to_sender'");

/** The courier has the parcel now. A label waiting for pickup is not with the courier yet. */
export const withCourier = (o = "o") =>
  `(${o}.status in ('label_created', 'shipped', 'out_for_delivery') and ${shipment(o, `cs.status in (${MOVING})`)})`;

/** Marked as sent with no linked shipment at all: someone has to find the parcel. */
export const custodyUnconfirmed = (o = "o") =>
  `(${o}.status in ('shipped', 'out_for_delivery') and not ${hasLinkedShipment(o)})`;

/**
 * Marked as sent, but the courier does not confirm having the parcel: no
 * shipment, only a label, or one that is lost, returned or finished. With
 * `withCourier` this covers every sent order, so no money goes missing
 * between the two.
 */
export const sentNotConfirmed = (o = "o") =>
  `(${o}.status in ('shipped', 'out_for_delivery') and not ${withCourier(o)})`;

/**
 * The tracking number Shopify shows for an order that SATURN has no parcel
 * for and that no person ruled out (`allowResend` saved `dismissed`), as a
 * select list with its `from`. `org` and `order` are SQL expressions.
 */
export const openShopifyNumber = (org: string, order: string) =>
  `min(i.tracking_number) from shopify_order_imports i
    where i.organization_id = ${org} and i.order_id = ${order} and nullif(btrim(i.tracking_number), '') is not null
      and not exists (select 1 from shipments s
                       where s.organization_id = ${org} and s.order_id = ${order} and s.tracking_number = i.tracking_number)
      and not exists (select 1 from shipment_requests d
                       where d.organization_id = ${org} and d.order_id = ${order} and d.status = 'released'
                         and d.response_body = '{"dismissed":' || to_json(i.tracking_number)::text || '}')`;

/**
 * An order has a parcel, or may have one nobody can rule out yet: linked,
 * asked for without a clear answer, one that may be its own, or a number only
 * Shopify knows. What the courier was asked to collect is then settled.
 * The first three are those of `cancellation_facts` in the database.
 */
export const parcelMayExist = (o = "o") => `(
  exists (select 1 from shipments ps where ps.organization_id = ${o}.organization_id and ps.order_id = ${o}.id and ps.status <> 'cancelled')
  or exists (select 1 from shipment_requests pq where pq.organization_id = ${o}.organization_id and pq.order_id = ${o}.id
              and (pq.status in ('pending', 'unknown')
                or (pq.status = 'succeeded' and not exists (
                      select 1 from shipments ps where ps.organization_id = ${o}.organization_id and ps.order_id = ${o}.id
                         and ps.tracking_number = coalesce(substring(pq.response_body from '"trackingNumber"\\s*:\\s*"([^"]+)"'), ps.tracking_number)))))
  or exists (select 1 from exceptions px where px.organization_id = ${o}.organization_id and px.order_id = ${o}.id
              and px.status = 'open' and px.reason_code = 'SHIPMENT_MATCH_CONFLICT')
  or (select ${openShopifyNumber(`${o}.organization_id`, `${o}.id`)}) is not null)`;
