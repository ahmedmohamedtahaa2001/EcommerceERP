# Orders: store sync, money and repair

Companion of [orders.md](orders.md).

## 1. Shopify

### An order arrives

By webhook or by the sync; both end in `ShopifyService.importPayload`, and the same order is recorded once. The order as the store sent it is always kept (`shopify_order_imports.payload`).

**Which product an item is** (`order-link.ts`), in this order:

1. the store's own product id, if the product is linked;
2. what a person said this item is (`shopify_product_matches`);
3. the SKU as written.

Names are never compared. Items without a SKU share their title over all sizes, so a match counts for one size only: by the store's product id, or by the name of the size when the store leaves the id out. An order that came in before SATURN read sizes is read again first (`size-not-read`). An order whose items were changed here by hand is left alone by a match, because nobody can say which of the store's items a line is. A match is ignored when its product is no longer on sale, or when a real product has that SKU by now.

An item nobody knows gets an archived stand-in product, the order enters, and its page says which item it is. Somebody with `products:write` chooses the product. Orders that still wait for their check get it at once, later orders from the start. No product is made and nothing is sent to the store. Then the order is checked again. A wrong choice is corrected on the order's page (*This order in Shopify → Change*): orders still waiting follow, orders already on their way keep what was written down.

An order that can't be recorded at all (no usable phone, no items) is listed under *Orders that did not enter*, with the reason. When a person tries again, SATURN first reads the order again from the store, and uses the kept copy if the store does not answer.

### The store changes an order we have

| What changed | Order not checked yet, or on hold | Later |
| --- | --- | --- |
| Items | taken over; stock held for the old ones is freed | not taken. Problem `SHOPIFY_ITEMS_DIFFER`, closed by itself when both agree |
| Address | taken over, with a note | taken over. Once the label is made, also problem `SHOPIFY_ADDRESS_CHANGED`: the label has the old one |
| Phone | problem `SHOPIFY_PHONE_CHANGED` | the same |
| Money | always taken | always taken |

An edit of ours that still waits is never overwritten. The same address written another way, one item split over two lines, or a phone number SATURN has already, is no difference.

### We change an order

A person's edit is queued (`shopify_pending_writes`) with what it replaced, and sent within seconds. Before sending, SATURN reads the order from the store:

- **The store still has what the edit replaced, or what SATURN itself sent since, or already has the new version:** sent, or nothing to do. What goes out is written down before it does (`detail.sent`, the last five), so a lost answer or a second save is not taken for somebody else's change.
- **The store has something else:** nothing is sent and it is not tried again. The order's page shows *changed here and in the store*. A person chooses **Send ours** or **Keep the store's**. *Send ours* counts for the version they saw; if the store changes once more, they are asked again. *Keep the store's* on an order that was checked already leaves its items and opens `SHOPIFY_ITEMS_DIFFER`.

Items are changed by their difference, so a repeated send does not add twice. If SATURN has several sizes under one stand-in code and their number should change, nothing is sent: it can't say which size is meant.

### Delivered

An order is delivered when the store shows a delivered parcel, nothing is left to send, and no other parcel is on its way. One parcel that came back doesn't make the whole order returned while others are on their way.

### To check on a test store

- Whether `quantity` of an order being edited counts refunded units. SATURN accepts either way of counting.
- The cost of reading a page of 50 orders with the product id of each item. If Shopify calls it too large, SATURN reads without the ids and goes by SKU.

## 2. Cash and payments

- `payments` holds what is due, what the courier's statements report (`collected_minor`) and the state. Only the payment rules change it.
- **Delivered does not mean collected.** The console says so when somebody marks an order delivered by hand.
- **Part of the money is not all of it.** The state is `partially_collected`, and the page shows collected and outstanding.
- Courier's money reaching the business is another step (settlements).
- Refunds are asked for on the Returns page after the inspection and approved by somebody else. SATURN moves no money.
- The reconciliation of orders and shipments reports differences and changes nothing.

## 3. When something failed

Every failure says what it was, for which order, why, and whether trying again is safe.

| What you see | What happened | What to do | Safe to repeat |
| --- | --- | --- | --- |
| Order on hold with a reason | the check found a problem | fix it, check again | yes, stock is held once |
| "Somebody else is working on the same thing" | two checks at once | wait a few seconds | yes |
| Unknown item | the store's product is not linked | choose the product, check again | yes |
| *Did not reach the store* | Shopify refused or did not answer, tries used up | read the reason, **Send again** | yes, the same version is sent |
| *Changed here and in the store* | both sides changed it | compare, choose | the choice is final |
| Shipment "may exist" (`SHIPMENT_CREATE_UNCLEAR`) | the courier's answer was lost | look at the courier first | **no**, SATURN does not repeat it by itself |
| Order did not enter | phone or items missing | correct it in the store, try again | yes, it enters once |
| Bulk action: *did not go through* | each order and its reason is listed | open the order | yes |
| An event on the health page | nobody could read it | try again from there | yes |

Where to look: the order's page (problems, store, history), *Exceptions*, *Integration health*, *Automations → What happened*, the audit log.

## 4. Going back

The migration `20270111000100` adds one table, three functions and an index, and replaces two trigger functions. Code from before it works on the new database. To go back, put back the two trigger functions from the migration where they were last defined and deploy the older code. The table of matched products can stay.
