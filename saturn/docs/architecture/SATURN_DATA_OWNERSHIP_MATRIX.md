# SATURN — data ownership matrix

Who may change each field. **Owner** wins on conflict. "Edit in SATURN →
sent" means a signed-in person may change it in SATURN and the change is
queued to the owner (outbox); background work never changes the owner's copy.

| Entity · field | Owner | Edit in SATURN | Pull rule |
| --- | --- | --- | --- |
| Product title, description, status, images | Shopify | yes → sent | pull never overwrites a waiting edit |
| Variant price, compare-at | Shopify | yes → sent | 3-way merge with agreed baseline |
| Variant SKU, barcode | Shopify | yes → sent | |
| Variant unit cost | Shopify | yes → sent | |
| Materials (`MAT-…`) | SATURN | yes, never sent | not pulled |
| Stock on hand at `SHOPIFY-` locations | Shopify | person changes sent (not `ORDER_SHIPPED`) | 3-way merge; read-only stores mirror Shopify |
| Stock at SATURN-only locations, reservations, bins | SATURN | yes | — |
| Order number, placed time, totals, payment status | Shopify | no | pulled |
| Order status (cancel, fulfil, delivered) | SATURN (operations) | yes → sent | Shopify changes become notes/events |
| Order address, items | Shopify, editable in SATURN | yes, only while `pending`/`on_hold` without reservation → sent | later Shopify item changes become a note |
| Order confirmation, holds, exceptions, notes | SATURN | yes | — |
| Customer name, email, phone, address | Shopify | yes → sent | a SATURN edit wins; on read-only stores it is kept and the baseline stays (R2) |
| Customer segments, lifecycle, tags in SATURN | SATURN | yes | — |
| Shipment status, tracking events, COD collected | Bosta | no | forward-only; final states never reopen |
| Shipment create | SATURN (person) | yes → Bosta, once per order (create log) | — |
| Profit, business costs, settlements | SATURN | yes | computed |
| Ad spend (design) | Meta | no | pulled daily, settled after 28 days |
| Accounting entries (design) | SATURN → Odoo | sent | Odoo read for reconciliation only |
