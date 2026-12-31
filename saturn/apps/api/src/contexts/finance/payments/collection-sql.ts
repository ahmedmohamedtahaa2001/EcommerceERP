import { courierDelivered } from "../../sales/orders/custody-sql";

// Analytics reads courier custody through finance, which may use sales.
export { sentNotConfirmed } from "../../sales/orders/custody-sql";

/**
 * SQL for COD money on a `payments` row, so every screen counts it the same
 * way. `collected_minor` is what courier statements report; it says nothing
 * about whether the courier has paid the business. Use on COD payments only.
 *
 * Contexts that may not import finance (automation, customers, platform)
 * repeat these expressions; keep them the same.
 */

/** Collected, at most the amount due: an extra on one order can't hide another's shortage. */
export const codCovered = (p = "p") =>
  `least(greatest(${p}.collected_minor, 0), greatest(${p}.amount_minor, 0))`;

/** Still to collect; never below zero. */
export const codOutstanding = (p = "p") =>
  `greatest(${p}.amount_minor - greatest(${p}.collected_minor, 0), 0)`;

/** Waiting for all or part of its cash. */
export const codOpen = (p = "p") =>
  `(${p}.status in ('pending', 'pending_collection', 'partially_collected') and ${p}.amount_minor > 0)`;

/**
 * What a customer is asked to pay and what they paid already, for calls and
 * messages, as select items `amount_minor` (to pay on delivery) and
 * `paid_minor`. On an order `o` left joined to its COD payment `p`. An order
 * with a payment that isn't COD is paid: asking for its total again is wrong.
 */
export const askedOfCustomer = (o = "o", p = "p") => {
  const paidAhead = `(${p}.id is null and exists (select 1 from payments ap where ap.organization_id = ${o}.organization_id and ap.order_id = ${o}.id))`;
  return `case when ${paidAhead} then 0 else coalesce(${p}.amount_minor, ${o}.total_minor) end as amount_minor,
          case when ${paidAhead} then ${o}.total_minor else coalesce(${p}.prepaid_minor, 0) end as paid_minor`;
};

/**
 * On an `orders` row: the customer took the order. `closed` is reached from
 * `delivered` and from `returned_to_sender`; a refused order brings no cash.
 */
export const orderHandedOver = (o = "o") =>
  `(${o}.status = 'delivered' or (${o}.status = 'closed' and not exists (
     select 1 from order_events re where re.organization_id = ${o}.organization_id
        and re.order_id = ${o}.id and re.to_status = 'returned_to_sender')))`;

/**
 * COD on a delivered order that the courier itself confirms: it reported
 * delivering the parcel, or reported part of its cash. Shopify saying
 * "delivered" is not the courier saying it holds the money.
 */
export const courierOwes = (o = "o", p = "p") =>
  `(${orderHandedOver(o)} and ${codOpen(p)} and (${p}.collected_minor > 0 or ${courierDelivered(o)}))`;

/** The rest of the open COD on delivered orders: shown apart, never as owed by the courier. */
export const deliveredUnconfirmed = (o = "o", p = "p") =>
  `(${orderHandedOver(o)} and ${codOpen(p)} and not (${p}.collected_minor > 0 or ${courierDelivered(o)}))`;
