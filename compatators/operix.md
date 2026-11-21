# Competitor Analysis — Operix (operix.co)

> ⚠️ **Name collision, read first.** This competitor is called **Operix**, the
> same name used for our project in `FEATURES.md` and `CLAUDE.md` ("Operix ERP").
> operix.co is a live, paying SaaS in **the same market** (Egypt + GCC ecommerce
> operations, COD, couriers, warehouse) with social accounts (`Operixerp` on
> Facebook and Instagram), a Shopify app, a Zid app, and an explicit "not the same as
> other companies named Operix" section on its About page. If we ship under
> "Operix" in Egypt we risk customer confusion, SEO competition for our own name,
> and possibly a trademark dispute. **Recommendation: decide the product name
> before any public launch.** `ROADMAP.md` already uses "Ops Hub."
> (Not legal advice; check trademark registrations in Egypt and the UAE if the name matters.)

> **Method.** Read-only review on 2026-11-18 of the public site: home
> (`#modules`, `#features`, `#integration`, FAQ), `/pricing`,
> `/cod-order-confirmation`, `/order-management-egypt`, `/about`, `/support`,
> `/terms`, `/refund-policy`, `/shipping-policy`, `/privacy`, the signup form
> fields (not submitted), and **15 product screenshots** published on the landing
> page (order detail, activity timeline, stock, tickets, customer profile, customer
> list, Bosta zones, purchase order, POS, integration logs).
>
> **Limits.** No account, so the app wasn't used. Only 1 of 17 FAQ answers
> expanded in the browser, but most answers are repeated on the subpages. The
> screenshots show real customer data; no personal data is copied here.

---

## 1. What Operix (operix.co) is, in one paragraph

Operix is a **cloud order management system (OMS) for COD ecommerce in Egypt and
the GCC**, built by **Bab Rizq General Trading L.L.C (Dubai, founded 2022)** with
its office in **Sidi Gaber, Alexandria**. It runs the full order cycle in Arabic and
English: **smart COD confirmation → warehouse → courier handover and tracking →
returns / exchanges via tickets → CRM**, plus **purchase orders, POS and an
integration API**. It's sold with **custom per-store pricing**, onboarding by their
team, and **white-label subdomains** (`mystore.operix.co`). The landing page shows
client logos (Devailo, Stanvi, Valora, Mathoona, JOEX, Beauvive, Khiam) and claims
"hundreds of e-commerce stores."

**Of all the competitors so far, operix.co is the closest to Ops Hub in scope:
an ops system of record, not a chat tool.** Nexus, Bosla and Botopia are
conversation-first. Operix is order, warehouse and courier-first, like us.

---

## 2. Positioning and messaging

- Headline: "Your all-in-one system to **Manage, Automate and Control** your e-commerce operations."
- Story: "from cash-on-delivery confirmation and warehouse management to shipping, delivery, returns, and customer retention."
- **"How is Operix different from standard ERP or WMS software?"** A generic OMS
  "stops at 'order received'. In Egypt the real work starts there": confirming COD,
  filtering fake or duplicate orders, multiple couriers, collection per courier, exchanges and refunds.
- **Buyer checklists** on SEO pages (smart for sales):
  - *COD confirmation software*: does it check every order before the label prints? Does it separate trusted repeat customers from risky ones? Can agents see full order and customer history while confirming? Does it hand off to couriers and track delivery and cash?
  - *OMS for Egypt*: COD confirmation before shipping? Your couriers (Bosta, J&T, Aramex, Mylerz, Turbo)? Delivery and cash per courier? Arabic and RTL? Setup without a developer?
- Six "Why choose Operix" cards: cloud-based, all-in-one, **Smart Order Confirmation**, **custom pricing by monthly orders**, **custom branding**, continuous updates.
- Testimonials (first name + initial, role only) push: no more spreadsheets, **lower RTO**, **all couriers on one screen**, ticketing between support and the warehouse, **scaling 800 → 4,000 orders/month without doubling the team**, accurate stock and no overselling.
- **AI-search optimisation**: the About page has an "Operix at a glance" fact box and a
  disambiguation paragraph written for LLM answer engines ("When people ask about Operix
  together with e-commerce … they mean Operix at operix.co"). That is a deliberate land-grab on the name.

---

## 3. Modules (from `#modules` + screenshots)

| Module | Sub-features listed | Seen in the screenshots |
|---|---|---|
| **Order Management** | Order processing automation · status and live tracking · payment and COD handling · notes and activity history · **sales agent management** | Order detail: order code with a **store prefix** (`SY-<STORE>-<n>`), a **confirmation badge "Auto Confirm"**, customer info (name with an **order-count badge "(2)"**, phone, email, delivery address, **customer since**, customer note), **Order Type (Sales)**, **Pricelist**. Tabs: **Order lines · Order Source · Customer History**. Lines show unit price, qty, **discount %**, total before discount, total, and a sparkline icon per product. |
| (Activity timeline) | | A per-order timeline grouped by day, each entry with actor (**"Bot User"** for automated changes vs. named staff), field, and old → new value: Warehouse `Fulfillment → Shipped`; Delivery `Pending → Picked Up → In Transit → Out For Delivery → Courier Delivered`; **Payment Status `Pending → Awaiting Delivery → Pending Collection`**; Delivered Date; **Delivery Assignee**. So order, warehouse, delivery and payment are **separate status tracks.** |
| **Warehouse Management** | Inventory management · **receiving and putaway** · stock movement tracking | Stock page KPIs: **Total Quantity (on hand) · Stock Value (on-hand value) · Available Quantity (available to allocate) · Outgoing Quantity (in outgoing movements)**. Columns: product, SKU, unit price, **Quantity, Expected Quantity, Available, Incoming, Outgoing, Reserved**, Adjust. Filters: warehouse, products, variants, **shipping company**. Export to Excel; ⌘K search. |
| **Ticket System** | Centralized tickets · **exchange and refund management** · priority and status tracking · internal notes and activity history | Ticket board **by department**: Last Mile, Customer Service, Finance, Logistics, Sales, Warehouse. Each shows counts for New / In Progress / Pending / Solved / Cancelled / Closed. Table: ticket ID (`T624`), created, customer, **type (Complaint …)**, **category (Product Service / Other …)**, assigned date, **assigned team**, **ticket source** ("Social Media Team – Messages", "Sales Team – Inbound Calls"). "New Inquiry" button; configurable columns; export. |
| **CRM** | Segmentation · purchase history and behaviour · notes and communication logs · **customer automations** | Customer list: name, phone, **province, zone**, **total / delivered / cancelled orders** (sortable), filters by province and zone, export, column picker. Customer profile: phone, address, created, last activity, **confirmation suggestion (Auto Confirm)**; **multiple addresses** (from Shopify) with "account status" and "default address" toggles; order history with confirmation-suggestion column, type, province / zone / street / **national address**; buttons for Activity Log, **Create Order**, Edit, Delete; previous / next navigation. |
| **Shipping Management** | Courier integrations · shipment tracking and status updates · **performance and delivery analytics** | Courier settings ("Edit Bosta"): sections **Webhooks · Pickup · Return · Fees · Zones/Tiers · Options**. **Zones/Tiers**: group provinces into zones, each with **Delivery Cost, Return Cost, Delivery Time (days), Return Time (days)**. "Zones are used to define the Fees and **SLA** for selected provinces." |
| **Purchase Order Management** | PO creation · supplier / vendor management · PO status and delivery tracking | PO detail: PO number, vendor, created, **status Confirmed**, **warehouse**, **expected arrival**, confirmed at; **totals before VAT / VAT / total**, each also split **Received** and **Rejected**; line items with item cost, qty, **received qty and rejected qty progress bars**, VAT %, VAT amount, amount after VAT; a **Delivery Log** button; previous / next across POs. |
| **API Integration** | System connectivity · real-time sync · automated workflows | **Sales Integrations Logs**: every inbound order event with created, **status (SUCCESS / …)**, **tries**, source (Shopify), **integration key** (store), order ID, log message, and actions **"Edit & retry"** and **"Copy cURL"**. Filters by date, IDs, key, status; export. |
| **POS** | Fast order processing · **cashier and shift management** · payments and transaction tracking | "New Sale" register: multiple open tickets (`001`, +), product grid by category with stock badges, **barcode scan**, cart with **line discount %, gift card**, per-line note with an "Emergency" flag, tax, keypad (Qty / % / Price), customer and note attachments, **save order / cancel order**, payment. |

### 3.1 Smart Order Confirmation (their main differentiator)
- Every incoming order is **scored** and gets a suggested path:
  1. **Auto Confirm**: trusted repeat customers, with no call.
  2. **Normal Confirm**: an agent calls, with full activity history on screen.
  3. **Double Check**: suspicious, incomplete or duplicate orders.
  4. **Spam**: blocked before anything ships.
- Only confirmed orders go to the label and courier. After handover they **track delivery and cash collection per courier.**
- The suggestion is shown as a badge on the order, the customer profile and the order-history rows.

---

## 4. Integrations

| Type | Integrations |
|---|---|
| Storefronts | **Shopify** (official app; two-way product sync; **Operix is the source of truth for stock, pushed to Shopify per location**; collections map to stock categories; multi-currency), **WooCommerce / WordPress**, **EasyOrders**, **LightFunnels**, **Zid** (separate "Operix for Zid" app with its own privacy policy) |
| Couriers | **Bosta, J&T Express, Aramex, Mylerz, Turbo** (+ one unnamed partner logo) |
| Messaging | **WhatsApp, Messenger, Instagram, SMS Misr** (logos in the integration section; the depth isn't described) |
| AI | **OpenAI, Claude, Gemini** logos. No AI feature is described anywhere in the text, so this is likely planned or minor. |
| Payments (their own billing) | Paymob (card) |

---

## 5. Pricing and commercial terms

| Plan | Orders / month | Users | Store integrations | Extras |
|---|---|---|---|---|
| **Starter** | up to 2,000 | 2 | 2 | API access, full onboarding and setup, live training, standard support |
| **Pro** | up to 5,000 | 5 | 4 | + advanced reports and analytics, **shared account manager** |
| **Growth** | unlimited | unlimited | unlimited | + **dedicated account manager**, 1-to-1 business scaling sessions |

- **All prices are "custom, contact us for a quote"**, in EGP, based on monthly orders, users and store integrations. No public numbers.
- Monthly subscription; card payment via **Paymob**; cancel any time (active to month end); **full refund within 14 days of the first payment**; price changes announced 30 days ahead.
- **Activation within 24 hours** of signup or payment (not instant self-serve; a team activates the account).
- Signup form (3 steps: your details → your company → launch) collects: name, email, **job title**, country, phone, company name, **store URL**, **company size**, **monthly order volume**, **industry**, how you heard, **referral code**, **"what's your biggest challenge" (500 characters)**, and **your Operix subdomain**.

---

## 6. Infrastructure, security and data (as published)
- Hosted on **Google Cloud, Frankfurt (EU)**, with **Cloudflare** in front; HTTPS everywhere.
- **Tenant isolation by company identifier** (a shared database with a tenant column).
- Retention: accounts and usage data up to 24 months after closure; order and financial records as long as the law requires; encrypted backups.
- On Shopify uninstall: tokens are deleted immediately, but orders, products and stock stay as business records.
- Liability capped at 3 months of fees; "as is"; maintenance windows allowed. No SLA, MFA or audit-log claims are made publicly.

---

## 7. Strengths and weaknesses

**Strengths**
- **Same core as us, already in market**: confirmation, warehouse, couriers, tickets, CRM, POs, POS, with real customers and testimonials.
- **Five Egyptian couriers** today, with **zone tiers for delivery and return cost and SLA days** per courier.
- **Smart confirmation scoring** with 4 outcomes, visible everywhere.
- **Separate status tracks** for warehouse, delivery and payment, with a clear old → new timeline and a "Bot User" actor for automation.
- **Department-based ticket board** (Last Mile, CS, Finance, Logistics, Sales, Warehouse) with the ticket source (which team or channel).
- **PO receiving with received vs. rejected quantities and VAT.**
- **Integration log with "Edit & retry" and "Copy cURL."** Excellent for ops support.
- **POS**: covers brands with a physical shop (omnichannel stock).
- **White-label**: subdomain, logo, colours, and company details on labels.
- **Zid + Salla-adjacent GCC reach** (Zid app), LightFunnels, EasyOrders.
- Strong SEO and AI-answer optimisation of the brand name.

**Weaknesses / not visible**
- **No public pricing**, and activation is manual (within 24 h). Sales-led only.
- **No AI features described** despite the AI logos.
- **No WhatsApp confirmation flow described.** Confirmation appears to be **agent-driven** (calls) plus auto-confirm; there's no button-based WhatsApp confirmation like Bosla's.
- No public API docs (API access exists per plan, but there's no reference).
- No mention of **COD reconciliation / settlements**, real profit, landed cost, reorder suggestions, cycle counts, pick lists or scan-validated packing.
- No public security posture (MFA, audit log, encryption at rest are not mentioned).
- Shared-database tenancy "by company identifier." We use Postgres RLS, a stronger guarantee worth marketing.

---

## 8. What operix.co does better than Ops Hub

| Area | operix.co | Ops Hub today |
|---|---|---|
| **Smart confirmation scoring (4 paths)** | Auto / Normal / Double check / Spam, shown on order and customer | `risk` module (COD risk score) + duplicate detection; no 4-path confirmation workflow or badge in the UI |
| **Courier coverage** | Bosta, J&T, Aramex, Mylerz, Turbo live | Bosta live; Posta + J&T planned; generic HTTP carrier adapter |
| **Courier zone tiers** | Provinces → zone with delivery and return **cost** and **SLA days** per courier | `geo` and `routing` modules exist; no zone-tier cost / SLA screen |
| **Separate status tracks** | Order · Warehouse · Delivery · **Payment (Pending → Awaiting delivery → Pending collection → …)** | State machine + COD module; check whether payment / collection status is surfaced as its own track in the UI |
| **Readable activity timeline** | Old → new chips per field, bot vs. human actor, grouped by day | Full audit exists (actor, before, after); a timeline UI on the order page should be confirmed |
| **Department ticket board** | 6 teams × 6 statuses, type, category, source | `tickets` module in the API; **no web page** |
| **Integration log with retry and cURL** | Per inbound event: tries, status, edit and retry, copy cURL | DLQ replay exists in the backend; no operator-facing "integration logs" page |
| **PO receiving UI** | Received vs. rejected per line, VAT, delivery log | `purchase-orders`, `receiving` modules exist; **no web pages** |
| **POS** | Register with barcode, discounts, gift cards, shifts | None |
| **White-label** | Subdomain, logo, colours, label details | Not present |
| **Storefronts** | Shopify, WooCommerce, EasyOrders, LightFunnels, Zid | Shopify |
| **Customer addresses** | Multiple addresses per customer, default flag, national address | Check: single shipping address per order? |
| **Price lists and order types** | "Pricelist" and "Order Type (Sales)" on orders | Not present |
| **Order code with store prefix** | `SY-<STORE>-<n>` across multi-store | Check multi-store numbering |
| **Signup qualification** | Order volume, size, challenge, referral code, subdomain | `bootstrap-owner` CLI only; self-serve signup M-13 open |

## 9. What Ops Hub does better than operix.co (our moat)

| Area | Ops Hub | operix.co (public info) |
|---|---|---|
| **Money correctness** | Integer minor units, **COD reconciliation gap (MR-10)**, settlements, daily reconciliation, accounting export | "Tracks delivery and cash collection" only; no reconciliation or settlement story |
| **Reliability** | Idempotency keys on every write, transactional outbox, DLQ replay, full audit by design | Not described (the retry log suggests partial coverage) |
| **Tenant isolation** | **Postgres RLS on every table** | "Separate company identifier" |
| **Warehouse execution** | Pick lists (MR-13), **scan-validated packing (MR-14)**, handover manifest (MR-15), per-worker metrics (MR-16), putaway, cycle counts | Receiving, putaway, movements; no pick/pack scanning described |
| **Purchasing intelligence** | **Reorder engine, supplier scorecards, landed cost** | PO creation, vendors, delivery tracking |
| **Returns** | Return policy per tenant, **exchange-first offer**, standard reasons | Handled as tickets ("exchange and refund management") |
| **Delivery analytics** | Cycle KPIs order → handover → delivered, exception routing by Bosta codes, exception SLA | "Performance and delivery analytics" (not detailed) |
| **Public tracking page** | `/track` | Not mentioned |
| **Developer platform** | API keys, OpenAPI 3.1, outbound webhooks, MCP planned | "API access" per plan, no public docs |

**Positioning takeaway:** operix.co is the **direct head-to-head competitor**: same
buyer (Egyptian COD brand ops manager), same pitch (orders, confirmation, warehouse,
couriers). They win today on **breadth and go-to-market** (5 couriers, POS,
white-label, tickets UI, a live customer base). We can win on **depth and
correctness**: money reconciliation, warehouse execution with scanning,
reliability, a public API, and on the **front-of-order automation** that none of the
ops players have (WhatsApp button confirmation, follow-ups; see `bosla.md`).

---

## 10. What we're missing and should copy (prioritised)

Legend: 🟥 high value, fits our scope · 🟧 medium · 🟩 low or out of scope.

### 10.1 Confirmation
- 🟥 **Four-path confirmation scoring** (Auto / Normal / Double check / Spam) on
  top of our `risk` score and duplicate detection, shown as a **badge on the order,
  the customer and the order history**, with an agent queue for Normal / Double check.
  Combine with **WhatsApp button confirmation** (from `bosla.md`) to beat both.
- 🟥 **Agent confirmation screen** with the customer's full history (total, delivered and cancelled counts) next to the call.

### 10.2 Shipping
- 🟥 **More couriers: J&T (already planned), Aramex, Mylerz, Turbo.** Courier
  coverage is a deciding checklist item for buyers. The generic HTTP carrier adapter should make each cheaper.
- 🟥 **Courier zone tiers**: province groups → delivery cost, return cost, delivery SLA days, return SLA days, per courier. This feeds checkout shipping fees, courier choice, profit, and SLA breach detection (MR-09 / MR-11).
- 🟧 Per-courier settings sections: webhooks, pickup, return, fees, zones, options.

### 10.3 Order page UX
- 🟥 **Separate status tracks on the order**: order / warehouse / delivery / **payment-collection**, each with its own badge. Our state machine and COD module have the data.
- 🟥 **Activity timeline**: grouped by day, old → new value chips, **"System / Bot" actor vs. human**, delivery assignee. Render it from our audit log.
- 🟧 Order tabs: **Order lines · Order source · Customer history**; customer order-count badge; "customer since."
- 🟧 **Store-prefixed order numbers** for multi-store tenants.
- 🟧 **Price lists and order types** (sales / exchange / replacement / B2B), which also ties to the quotes idea in `botopia.md`.

### 10.4 Tickets
- 🟥 **Tickets web page with a department board**: a teams × statuses grid of counts,
  plus type, category, source (which team or channel), assigned team, and exchange and
  refund tickets linked to our returns flow. The backend `tickets` module exists.

### 10.5 Purchasing and receiving screens
- 🟥 **PO detail and receiving UI**: received vs. **rejected** quantity per line with
  progress bars, VAT per line, totals split by received / rejected, expected
  arrival, warehouse, delivery log. The backend exists (`purchase-orders`, `receiving`, `suppliers`).

### 10.6 Integration operations
- 🟥 **"Integration logs" page**: every inbound webhook or sync with status, tries,
  source, store key, order ID, message, **Edit & retry** and **Copy cURL**. Our DLQ
  replay backend makes this mostly a UI task, and it cuts support load.

### 10.7 Stock page
- 🟧 Add **Stock Value** (on-hand value at cost) and **Expected / Incoming / Outgoing**
  columns to the availability page, and a **shipping-company filter** (stock committed to a courier).

### 10.8 Customers
- 🟧 **Multiple addresses per customer** with a default flag, plus **national address** (useful for KSA).
- 🟧 **Delivered / cancelled counts per customer** in the list (it feeds the confirmation score).

### 10.9 Storefronts and markets
- 🟧 **EasyOrders, WooCommerce, LightFunnels, Zid** connectors (Zid + Salla for KSA).
- 🟧 Shopify: **Ops Hub as stock source of truth, pushed per location**. Matches ROADMAP Section 18.

### 10.10 Go-to-market
- 🟥 **Resolve the product name** (see the warning at the top).
- 🟧 **White-label**: tenant subdomain, logo and colours, company details on labels and on the `/track` page.
- 🟧 **Signup that qualifies**: monthly orders, size, biggest challenge, referral code, subdomain choice. Feeds self-serve signup (M-13).
- 🟧 **Buyer checklists** on our landing pages, and an "at a glance" fact box for AI search.
- 🟧 **Plan structure** by orders / users / stores with onboarding included. Consider **public prices** as a differentiator (operix.co, Bosla's custom tier and Botopia all hide them).
- 🟩 **POS**: only if target brands have physical shops. It's large scope.

---

## 11. All competitors at a glance

| Capability | operix.co | Bosla | Nexus | Botopia | Ops Hub |
|---|---|---|---|---|---|
| Type | Ops SaaS (OMS) | Chat-commerce SaaS | CRM / CS SaaS | Automation agency | Ops SaaS (OMS / WMS) |
| COD confirmation | ✅ 4-path scoring, agent-led | ✅ WhatsApp buttons | 🟡 recipe | 🟡 custom | 🟡 planned |
| Couriers | ✅ 5 | Bosta (+ShipBlu status) | AWB print | ❌ | Bosta (+2 planned) |
| Courier zone cost / SLA | ✅ | 🟡 fee per governorate | ❌ | ❌ | ❌ |
| Warehouse depth | 🟡 receive / putaway / moves | 🟡 basic | 🟡 hidden | ❌ | ✅ + pick/pack scan |
| Purchasing | ✅ POs + VAT + rejected | ❌ | ❌ | ❌ | ✅ + reorder, landed cost |
| Tickets UI | ✅ by department | ❌ | ✅ | ❌ | 🟡 backend only |
| COD reconciliation / profit | ❌ (not described) | ✅ money chain | ❌ | ❌ | ✅ data, 🟡 UI |
| Integration retry UI | ✅ edit & retry, cURL | 🟡 webhook retries | ❌ | ❌ | 🟡 DLQ backend |
| POS | ✅ | ❌ | ❌ | ❌ | ❌ |
| White-label | ✅ | ❌ | ❌ | ❌ | ❌ |
| AI | ❌ (logos only) | ✅ strongest | ✅ | ✅ | 🟡 planned |
| Public API docs | ❌ | ✅ | ❌ | ❌ | ✅ OpenAPI |
| Public pricing | ❌ | ✅ | ❌ | ❌ | — |

---

## 12. Not verified (follow-up)
- Real app behaviour (no account; the screenshots are marketing captures).
- The remaining FAQ answers on the homepage accordion (most are restated on subpages).
- The Arabic site (`/ar`) for any Arabic-only claims.
- What the messaging integrations (WhatsApp, Messenger, Instagram, SMS Misr) actually do.
- Delivery analytics and "advanced reports" content.
