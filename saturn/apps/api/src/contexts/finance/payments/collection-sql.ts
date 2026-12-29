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
 * On an `orders` row: the customer took the order. `closed` is reached from
 * `delivered` and from `returned_to_sender`; a refused order brings no cash.
 */
export const orderHandedOver = (o = "o") =>
  `(${o}.status = 'delivered' or (${o}.status = 'closed' and not exists (
     select 1 from order_events re where re.organization_id = ${o}.organization_id
        and re.order_id = ${o}.id and re.to_status = 'returned_to_sender')))`;
