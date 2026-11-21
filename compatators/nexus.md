# Competitor Analysis — Nexus (nexus.aiforstartups.io)

> **Method.** Live, read-only walkthrough of a logged-in Nexus workspace on
> 2026-11-18, via the Playwright browser. Every sidebar module and its
> sub-tabs were opened and their visible text recorded. Nothing was created,
> saved, toggled, or submitted.
>
> **Limits.** The workspace has **no data** (0 orders, 0 customers), so every
> chart is empty. What is documented here is structure, labels, workflows,
> formulas and on-screen copy, not real behaviour under load. Their source code,
> bundles and private APIs were deliberately not inspected. The only backend
> facts recorded are those visible in the browser (they use **Supabase**, and
> the Settings footer says "MessengerHub v1.0.0").
>
> **Compared against.** The real Ops Hub codebase (`ops-hub/apps/api/src`,
> `ops-hub/apps/web/src`) and `ROADMAP.md`, not just `FEATURES.md`.
> `FEATURES.md` undersells what the backend already does.

---

## 1. What Nexus is, in one paragraph

Nexus describes itself as "The AI-Powered Ops OS for Ecommerce & Service
Teams." In practice it is a **customer-communication and CRM product
(it started life as "MessengerHub") that has grown an ops layer** (orders,
fulfillment queue, fulfillment analytics). Its centre of gravity is the
**conversation**: WhatsApp, Messenger, Instagram, TikTok, email and phone
calls all flow into one inbox, AI annotates them, and the CRM, ads
attribution and CS dashboards are built on top of that conversation data.
It targets Egypt and the Gulf: prices in EGP / LE, Salla (Saudi) integration,
an English/Arabic language switch, and AWB-label printing for local couriers.

**Ops Hub is the mirror image.** Its centre of gravity is the **order and the
stock ledger**: state machine, reservations, Bosta shipments, COD,
reconciliation, returns, receiving, putaway. Conversations are a side module.
Nexus is strong where we're thin, and we're strong where it's thin.

---

## 2. Navigation map (as of 2026-11-18)

```
Dashboard              /                       (Overview | Analytics tabs)
CRM                    /crm?tab=…              (11 sub-tabs, "CRM V2", old view still available)
AI Insights            /ai-insights            (Insights Dashboard | Quick Analysis | AI Assistant)
Customers              /customers
Orders                 /orders                 (Orders | Abandoned Carts; List | Kanban | Pipeline; "Try V2 beta")
Social                 /social                 (Calendar | Content | Approvals | Assets | Analytics | Ads | AI | Settings)
Fulfillment
  ├ Queue              /fulfillment
  └ Fulfillment Analytics /fulfillment/analytics (Overview | Bottlenecks | Team performance | Transitions audit | Exceptions)
Inbox
  ├ Messages           /messages               (Messenger | Posts & Comments | Email | WhatsApp automations)
  ├ Dashboard          /messages/dashboard
  ├ WhatsApp automations /messages/automations (+ /builder)
  ├ CS Dashboard       /cs-dashboard
  └ Calls              /calls                  (Dashboard | Active Calls | Call Logs | AI Reads | Settings)
Internal Chat          /internal-chat
Tickets                /tickets
Settings               /settings               (Organization | Integrations | AI | Modules | Invite | Access | Prospecting | Advanced)
Header: Workspace switcher · EN/AR language · theme · "Start Shift" · Sign out
```

Hidden business modules visible under **Settings → Modules** (toggled off in
this workspace): **Gamification** (points, badges, streaks, leaderboard),
**Shipping / Logistics**, **Inventory**. So Nexus has, or is building, an
inventory module, but it is **not on by default**. That confirms inventory is
not their core.

---

## 3. Module-by-module notes

### 3.1 Dashboard (`/`)
- "Welcome to your CRM overview": the home page is CRM-first, not ops-first.
- KPI cards: Total Customers, Total Orders, Total Revenue (EGP), **Unread Messages**.
- Orders Overview: a 4-status pipeline (Pending → Confirmed → Fulfillment → Delivered) and Average Order Value.
- Collapsible "Dashboard Filters"; a second "Analytics" tab can be turned on in Settings → Modules.

### 3.2 CRM (`/crm`), the most developed area
Sub-tabs: Command Center, Contacts, Companies, Customer 360, Deals / Pipeline,
Activities, Journey, Segments, Campaigns, Intelligence (AI), CRM Settings.

- **Command Center**: "Who to contact today, why, and what to do."
  Counters: Due Today, Stuck Deals, Hot Leads, At Risk. Panels:
  Today's Priorities, Hot Leads, At-Risk Customers, **Recovery Opportunities**,
  **Product Opportunities (reorder candidates)**, Pipeline Health, and
  **Integration Health** (Shopify, WhatsApp, Facebook/Messenger, Instagram, **SAP B1**).
- **Contacts**: filter by stage, source and type. **Companies / Accounts**: B2B accounts.
- **Customer 360**: a per-contact profile, opened from Contacts.
- **Deals / Pipeline**: kanban with drag-and-drop. Default stages are New Lead →
  Qualified → **Needs Pricing → Quotation Sent** → Negotiation → Won / Lost.
  KPIs: Total Value, **Weighted Value**, Win Rate, Avg Deal Size (in LE).
  Stages are configurable (name, colour, order).
- **Activities**: My / Team / Overdue, with due-today counts.
- **Journey** (worth studying): lifecycle stages with **rule-based automatic
  transitions**:

  | Stage | Rule |
  |---|---|
  | New Contact | No orders, no interactions |
  | Engaged | Messages or touchpoints in the last 30 days |
  | Qualified Lead | Has a deal or quote in the pipeline |
  | Opportunity | Deal stage is negotiation or quotation_sent |
  | First-Time Customer | Exactly 1 completed order |
  | Repeat Customer | 2+ orders |
  | VIP | Revenue above threshold (default 10,000) |
  | At Risk | No order in 90 days |
  | Lost | No order in 180 days |
  | Recovered | New order after an at-risk period |

  Each configured stage carries a probability weight (New Contact 5%, Lead 20%, …).
  Thresholds can be edited in CRM Settings → Journey Rules.
- **Segments**: a dynamic segment builder plus templates: High-Value Inactive
  (high LTV, 60+ days without an order), WhatsApp Hot Leads (lead score > 70),
  Complaint Recovery (complaint in the last 30 days), **Reorder Candidates**
  (repeat buyers, last order 30–90 days ago), VIP Buyers (top 10% by revenue
  over 12 months), Lost Quotes / Deals.
- **Campaigns**: "Build a call list, assign agents, track progress live." This
  is outbound calling or messaging campaigns run by agents.
- **Intelligence (AI)**: system-generated recommendations from behaviour,
  orders and interactions. Dismissing one suppresses only that instance.
- **CRM Settings**: Pipeline Stages, Journey Rules, AI Controls, Access Control.

### 3.3 AI Insights (`/ai-insights`)
- **Insights Dashboard, "Conversation Intelligence"**: inbound volume,
  annotation coverage, volume vs. risk, complaint and tone ratios, top intents,
  top themes (tags). It has **role lenses** (Sales, Marketing, Customer Service,
  Executive), the same data filtered for each audience. It runs on precomputed
  **daily rollups** for speed, and the page says so openly ("live-only fields
  are hidden until the raw-message path is optimized"). Exports to JSON and CSV.
- **Quick Analysis**: one-click canned analyses: Customer Behavior (30d),
  **Price Optimization** (90d), **Sales Forecast** (180d), **Inventory Analysis /
  slow movers** (60d).
- **AI Assistant**: natural-language questions over business data, with
  suggested questions ("best selling product this month", "who hasn't ordered
  recently", "AOV trend", "highest margin products", "when do customers
  reorder", "retention rate").

### 3.4 Customers (`/customers`)
- KPIs: Total, With Email, With Phone, **Shopify Customers, WhatsApp Customers**
  (customer counts split by acquisition channel).
- Label filter, page size, **"Fix Duplicates"** action, Create Customer.

### 3.5 Orders (`/orders`)
- Toolbar: **Export to Excel, Fetch Shopify order** (pull a single order on
  demand), **Fetch invoice links**, **Link Customers** (back-fill the
  customer↔order link), Create Order, **"Try V2 beta"** (they are rewriting it).
- Views: **List | Kanban | Pipeline**.
- **Kanban columns** reveal their full order status model, grouped into lanes:
  - *New Orders*: Unpaid, To Verify
  - *Preparing*: To Pick, Picked, Pickup Requested, Checking AWB, AWB Confirmed, To Pack, Packed, **Item problem, Address problem**
  - *Shipping*: AWB Created, Shipped
  - *Completed*: Delivered, Completed, Canceled, Returned, Failed Delivery
- **Pipeline view**: Volume (all time), **Requires Attention**, In Transit.
- **Abandoned Carts** tab: Total, Active, Converted, Pending Reminders,
  **Schedule Reminders**, Get Carts (pulls from Shopify), recovery messages.

### 3.6 Fulfillment Queue (`/fulfillment`)
- "Fulfillment Tasks": orders in status *fulfilling* appear here.
- **"Scan Order Sheet or Enter ID"**: barcode-driven entry to a pick task.
- **"Combine Orders"**: merges orders for the same customer into one shipment.
- Expand all / collapse all task groups.

### 3.7 Fulfillment Analytics (`/fulfillment/analytics`), the page you asked about first
Filters: date range (default 7 days), warehouse, channel, fulfillment status,
sub-status, picker, packer, courier, exception type, search.

**KPI strip**: Entered (window) · Queue / Queue amended / Picking / Picked /
Post-pick / Shipped / Delivered / Issues / Returns / Hold / Cancelled (all
*live*) · Avg, Median and **P90 cycle** · stage timings **Pending→Picking,
Picking duration, Picked→AWB, AWB→Packed, Packed→Shipped, Shipped→Delivered** ·
SLA met · **Reopened orders**.

Tabs:
- **Overview**: fulfillment funnel; SLA monitor (pending and picking
  compliance vs. creation time); **Live operations** table (Order, Task bucket,
  FO status, Sub-status, Picker, Packer, **Step age, Total age**, Items,
  **Risk**) with CSV export.
- **Bottlenecks**: seven stuck-work cards over the last 60 days, each with
  Count, Oldest order and Avg delay, plus a one-line *next action*. Clicking a
  card lists the matching orders:
  1. AWB not packed: "move into packing to reduce dock dwell time"
  2. Issue unresolved: inventory, address or courier problems
  3. Packed not shipped: hand off to the courier or trigger pickup
  4. Pending too long: assign pickers to the oldest orders
  5. Picked, no AWB: create or print labels
  6. Picking too long: support or reassign stuck picks
  7. Shipped, not delivered: follow up with the courier
- **Team performance**:
  - Picker table: Completed, Open, Scans, **Bad scans, Missing qty**, Avg pick, Score.
  - **Productivity score formula (shown on screen, V1):**
    `completed×10 + scans×0.5 − bad_scans×3 − missing×2 − delay_penalty` (60-minute window).
  - Packer table: packed+ orders, avg *proxy* duration. Their own note: "packing
    duration is approximated … where structured pack events are not stored."
- **Transitions audit**: every status change with Prev / New status, Prev / New
  sub-status, User, **Role**, When, **Prev dwell (s)**, Source. Exports to CSV.
- **Exceptions**: inferred signals: returns, item_short_lines,
  fulfillment_issue, wrong_barcode_scans, sub_status_item_problem,
  sub_status_address_problem. Their own note: "structured exception taxonomy is
  not stored end-to-end yet."

**Weaknesses they admit on screen:** SLA thresholds are hard-coded
("org-configurable SLA is planned (V2)"); there are no per-order breach reasons
and no breached-orders CSV; pack duration is a proxy; exceptions are heuristic.

### 3.8 Inbox / Messages (`/messages`)
- Channels: **Messenger, Posts & Comments** (public FB/IG comments as
  conversations), Email, WhatsApp.
- Active / Archived; filters for Advanced, **Ad** (conversations started by an
  ad click) and Important; Mark as read; New chat.
- **Inbox Dashboard**: Total messages, Unread conversations, **Average reply
  time**, Total conversations, Inbound / Outbound, hourly heatmap, platform
  split, **per-user performance**.

### 3.9 WhatsApp automations (`/messages/automations`)
- Philosophy, stated on screen: "guided order-based flows instead of a blank
  workflow canvas … one business event and one clear next action."
- **Recipes**: Order confirmed → customer template · Order shipped → customer
  update + internal note · **Payment due → reminder** · Return created → internal alert.
- Sub-areas: Flow builder (Test, **Versions**, Logs, Save, Publish), Templates,
  Campaigns, Audiences, Logs & Testing, **Run inspector**.

### 3.10 CS Dashboard (`/cs-dashboard`)
"Customer Service manager view: SLA, backlog, CSAT, agent performance, and AI oversight."
- Online agents and **occupancy** (from the last 30 minutes of app activity).
- **Shift management**: active shifts, link to timesheets.
- Inbound in the last 15 minutes vs. a previous-hour baseline.
- Open backlog, SLA at risk, SLA breached, **oldest waiting** (no first response).
- **First Contact Resolution** (closed tickets with no reopen).
- **First Response Time P50/P90**, **Resolution Time P50/P90**.
- AI coverage (messages annotated), top AI tags, **AI review queue** (filter by
  tags, risk flags, approval status), **live AI risk alerts** with quick actions,
  AI signal mix.

### 3.11 Calls (`/calls`)
- PBX integration. KPIs: total, inbound, outbound, **missed, answer rate**, talk
  time, avg duration, **calls under 30s**, **after-hours** total / answered / missed,
  hourly chart, per-extension performance.
- **Active Calls**: live monitor (direction, from/to, matched customer, extension, status).
- **Call Logs** with filters.
- **AI Reads**: recordings → transcript → tags + summary per call.

### 3.12 Internal Chat (`/internal-chat`)
DMs, groups, and **ticket-linked threads** (staff discuss a ticket in context).

### 3.13 Tickets (`/tickets`)
Statuses Open → Pending → Waiting → Resolved → Closed, priority filter, an
"All Entities" filter (tickets attach to customers, orders and other
entities), list view.

### 3.14 Social (`/social`), a full social-media management tool
- **Calendar** with content states Draft → In Review → Approved → Scheduled → Published / Failed.
- **Content** table synced from Facebook and Instagram; **Approvals** queue;
  **Assets** (upload, **Freepik search**, AI image generation).
- **Analytics**: publishing rate, engagement over time, engagement mix, content
  pipeline funnel, publishing consistency, and "Nexus Intelligence" (best day to post …).
- **Ads** (notable):
  - Meta Ads synced every 3 hours.
  - **"True ROAS" counts delivered orders only**, not purchases. An order is
    attributed to an ad if it arrives within 7 days of the chat that ad started
    (click-to-WhatsApp attribution).
  - An AI optimizer checks hourly and *recommends* changes. You apply them in
    Ads Manager, and Nexus runs a **7-day before/after check** on each change
    you mark as done.
  - Per-campaign opt-in "autonomous mode" can make writes.
- **Social AI**: Strategy & Insights, Content Studio, Live Optimizer,
  "Recommended to Boost" (organic posts scoring ≥ 70).
- **Settings**: connected pages, Page CTA button, Meta Ads token, **Conversions
  API** (server-side Purchase events, including for click-to-WhatsApp orders).

### 3.15 Settings (`/settings`)
- **Organization**: multiple workspaces per account, setup wizard, isolated data.
- **Integrations**: WhatsApp Business API, Facebook, Instagram, **TikTok
  Messenger**, Email (SMTP/IMAP; sending goes through Resend/SendGrid/Mailgun),
  **Shopify** (legacy webhooks *or* the new Shopify App connector, multiple
  stores), **Salla** (12 webhook events: order created/updated/status/cancelled/
  refunded/products/payment/shipment/address, customer created/updated),
  **Printing** (AWB labels via **PrintNode through n8n**, or "Nexus Print", a
  local agent on the printer PC).
- **AI**, the sales-bot configuration (very important):
  - AI replies to customers per channel (WhatsApp, Facebook, Instagram), sandbox mode, reply language "match the customer".
  - Product knowledge: **stock status (in stock / out of stock), product cards per reply**, unlinked-SKU handling.
  - **AI order creation** from chat (requires a flat shipping fee and a free-shipping threshold), with a confidence threshold.
  - Debounce, conversation history, max turns, **pause for N hours after a staff reply**, after-hours behaviour, handoff note.
  - Automatic follow-up if the customer goes silent.
  - **Learning from staff replies** on handed-off chats (immediate or after review).
  - Business brief (what you sell, price range, target customer, geography, USPs, tone), policies, CS annotation, variant attributes, **voice notes**, item intelligence, internal agents.
- **Modules**: per-workspace module toggles and sidebar customisation (pin a module). Hidden modules: Gamification, Shipping/Logistics, Inventory.
- **Access**: module-level access per member, **session tracking** (login
  history, session duration, messages per session), **Lead Handoff** to account managers.
- **Prospecting**: lead generation from **Google Maps data via DataForSEO**, with a monthly request cap and ICP profiles.
- **Advanced**: Facebook Marketing API credentials for Custom Audiences.

---

## 4. How it seems to work (inferred from the visible UI only)

- **Stack**: Supabase (Postgres + REST + Edge Functions), visible in browser
  network calls. Multi-tenant by `organization_id`. Radix-style tabs and toasts (a shadcn/ui-type frontend).
- **n8n is part of their runtime**: printing runs through an n8n webhook, which
  suggests other workflows do too.
- **Daily rollups** for analytics, with the live path still being optimised.
- **Two order models side by side**: an order status (kanban) and a separate
  **fulfillment-order (FO) status with sub-statuses** ("FO status is the latest
  fulfillment row"). Several features are "V1 / V2 / old view / beta", so the
  product is evolving fast and carries visible tech debt.
- **AI annotations on every message and call** (intent, tags, risk, complaint,
  tone) are the shared substrate that CRM, CS and AI Insights all read.

---

## 5. Where Ops Hub already stands (verified in the code)

The Ops Hub API has these modules: `accounting, api-keys, audit, auth,
automations, availability, bulk, catalog, cod, company, crm, customers,
delivery-analytics, dlq, events, exports, geo, inbox, integrations (bosta,
shopify, connectors), inventory, kpis, leads, notifications, operations,
orders, payments, playbooks, purchase-orders, putaway, receiving,
reconciliation, reorder, reports, returns, risk, routing, sandbox,
scorecards, segments, settings, settlements, shipments, stock, suppliers,
tickets, tracking, users, warehouse, webhooks`.

Web pages that exist: orders, returns, delivery, leads, performance,
warehouse, exceptions, products (+ import), inventory (availability,
movements, adjustments, transfers, reservations, locations), customers,
exports, bulk, users, reports, analytics, audit, api-keys, settings, agents,
integrations, public `/track`.

**Key finding:** the backend already has **tickets, inbox, automations,
segments, purchase-orders, suppliers, reorder, scorecards, reconciliation,
settlements, accounting and playbooks**, but **none of them has a web page in
`router.tsx`**. Much of the gap with Nexus is UI, not backend.

---

## 6. What Ops Hub does better than Nexus

| Area | Ops Hub | Nexus |
|---|---|---|
| **Inventory truth** | Stock ledger, reservations, availability, adjustments, transfers, locations, putaway, receiving | Inventory is a hidden, off-by-default module |
| **Purchasing** | Purchase orders, suppliers, supplier scorecards, reorder engine, landed cost | Not visible |
| **Money** | COD tracking, settlements, **COD reconciliation gap**, payments, accounting export, integer minor units | Revenue KPI only; no visible COD reconciliation |
| **Order integrity** | State machine, idempotency keys on every write, transactional outbox, DLQ replay, duplicate detection | Two parallel status models (order and FO); "V2 beta" rewrite underway |
| **Audit** | Every state change audited (actor, before, after) by design | Transitions audit only for fulfillment |
| **Exceptions** | Exception queue, Bosta exception-code routing, exception SLA | Admits "exception taxonomy is not stored end-to-end"; heuristic signals |
| **Scan-validated packing** | MR-14 done: scan the order, then each item, checking SKU | Has scans and bad-scan counts but packing time is a "proxy" |
| **Couriers** | Bosta adapter plus carrier webhooks, with Posta and J&T planned | AWB printing; courier integration depth not visible |
| **Returns** | Fashion return policy, exchange-first offer, standard reasons (MR-02..04) | Only "Return created → alert" recipe and a Returned column |
| **Public tracking page** | `/track` | Not visible |
| **Developer platform** | API keys, OpenAPI, webhooks out, MCP/playbooks planned | Developer section is password-gated and Facebook-only |

**Positioning:** Ops Hub is the **system of record** for stock, orders and money.
Nexus is a **system of engagement** for conversations and marketing. That
difference is our moat, so don't throw it away chasing their CX features.

---

## 7. What we're missing (gap list, prioritised)

Legend: 🟥 high value and fits our scope · 🟧 medium · 🟩 low or out of scope.
"Backend exists" means a module is already in `apps/api/src` and the gap is mainly UI.

### 7.1 Fulfillment and warehouse (our core, so close these first)
- 🟥 **Bottlenecks board**: the seven stuck-work cards (count, oldest, avg delay, next action, click-through list). It maps directly onto our state machine. Fits **MR-09 / MR-12 / MR-16**.
- 🟥 **Stage-timing metrics with P50/P90**: pending→pick, pick, pick→label, label→pack, pack→ship, ship→deliver, plus **reopened orders**. Extends MR-09.
- 🟥 **Configurable SLA per tenant / warehouse / channel, with per-order breach reasons and a breached-orders CSV.** Nexus hasn't shipped this ("V2"), so doing it first is a differentiator. We already have `orders/exception-sla.ts` to build on.
- 🟥 **Live operations table** with step age, total age and a risk column.
- 🟥 **Picker / packer productivity score** with a transparent formula. Copy the *idea* of showing the formula on screen. Our scan-validated packing (MR-14) gives *real* pack durations where theirs are a proxy. Fits **MR-16**.
- 🟥 **Order transitions audit view** (prev/new status, user, role, dwell time, source, CSV). The audit data already exists; this is a UI.
- 🟧 **Combine orders** (same customer, one shipment). `combine` appears in our order types, so check whether merging is implemented end-to-end.
- 🟧 **"Scan order sheet" entry point** to start a pick task. Fits **MR-13 pick lists**.
- 🟧 **AWB label printing**: PrintNode or a local print agent. We create Bosta labels, but there's no printing path.

### 7.2 Orders
- 🟥 **Kanban view** of orders grouped by lane (New / Preparing / Shipping / Completed), with **Item problem** and **Address problem** sub-statuses as visible columns.
- 🟥 **Abandoned carts + recovery reminders**. Only a mention exists in `automations/starter.ts`, with no flow or page.
- 🟧 **"Fetch single Shopify order"** and **"Link customers"** repair tools for operators.
- 🟧 **"Requires attention"** pipeline view.

### 7.3 Customers / CRM (backend partly exists: `crm`, `segments`, `leads`)
- 🟥 **Rule-based lifecycle journey** (New → Engaged → First-time → Repeat → VIP → At-risk → Lost → Recovered) with tenant-configurable thresholds. We have `at_risk` logic in `crm/service.ts`; formalise it into stages.
- 🟥 **Segments UI with templates**, especially **Reorder Candidates** (30–90 days since last order) and **High-Value Inactive**. Backend exists, no page.
- 🟥 **Duplicate customer merge ("Fix Duplicates")**. We detect duplicate *orders*; extend that to customers.
- 🟧 **Command Center**: "who to contact today and why".
- 🟧 **Customer KPIs by acquisition channel** (Shopify vs. WhatsApp vs. …).
- 🟩 B2B companies, deals pipeline with weighted value, and quotation stages. Only relevant if you sell B2B or wholesale.

### 7.4 Customer service (backend partly exists: `tickets`, `inbox`, `scorecards`)
- 🟥 **Tickets UI** linked to order, customer and return, with statuses Open / Pending / Waiting / Resolved / Closed and priority. Backend exists, no page.
- 🟥 **CS manager metrics**: FRT P50/P90, resolution time P50/P90, first-contact resolution, oldest waiting, SLA at risk / breached. Fits **MR-08 agent scorecards**.
- 🟧 **Inbox UI** (WhatsApp, IG, email). Backend exists; there's no page.
- 🟧 **Shifts and timesheets ("Start Shift")** for warehouse and CS staff, feeding occupancy and per-hour productivity.
- 🟧 **Session and activity tracking** per user (login history, session length).
- 🟩 Internal chat with ticket threads (Slack or WhatsApp groups usually cover this).
- 🟩 PBX call center with AI call reads. Separate product category.

### 7.5 Automations and notifications (backend exists: `automations`, `notifications`, `playbooks`)
- 🟥 **Recipe-based, event → one action automations UI** (order confirmed, shipped, **payment / COD due reminder**, return created, delivery failed). Their "no blank canvas" philosophy suits non-technical ops teams well.
- 🟧 **Versions, test mode and a run inspector** for automations.

### 7.6 AI / intelligence (`agents` page exists, `playbooks` planned in P4)
- 🟥 **One-click analyses** that run on *our* data: slow movers and inventory analysis, reorder timing, sales forecast. Our stock data is better than theirs, so these would be more accurate.
- 🟥 **Natural-language "ask your business" assistant** over orders, stock and COD. It maps onto the planned MCP server (P4).
- 🟧 **AI sales bot in chat**: answers with live stock status, sends product cards, **creates orders from chat** with a confidence threshold, hands off to staff and learns from staff replies. Very powerful *if* we ever own the inbox. It needs our availability API, which we already have.
- 🟧 **Role lenses** (Sales / Marketing / CS / Executive views of the same data).

### 7.7 Integrations
- 🟥 **Salla** connector, which opens the Saudi market. Their 12-event list is a ready checklist (section 3.15).
- 🟧 **Multiple Shopify stores per tenant**, and the Shopify App vs. webhooks modes.
- 🟧 **Meta Conversions API** sending **delivered** orders (not just placed ones). Only possible because we know delivery truth from Bosta.
- 🟧 **SAP Business One** connector. Nexus lists it in its integration-health panel, and your SAP/ABAP background is an edge here.
- 🟩 TikTok messenger, Google Maps prospecting (DataForSEO).

### 7.8 Platform and UX
- 🟧 **Per-tenant module toggles and sidebar customisation** (pin a module, hide unused ones).
- 🟧 **Multiple workspaces per account** (an agency or multi-brand owner switches between them).
- 🟩 Gamification (points, badges, streaks, leaderboard). It could suit warehouse pickers if paired with the productivity score.
- ✅ We already match them on Arabic/English i18n (keys with AR and EN values are a non-negotiable in `ROADMAP.md`).

### 7.9 Social / ads (out of scope for an ERP)
- 🟩 Content calendar, approvals, assets, social analytics, ad optimiser.
- The one idea worth stealing is **"True ROAS = ad spend vs. *delivered* orders"**,
  which is meaningful in COD markets where many orders never get delivered. We
  own delivery and COD data, so we could compute this better than Nexus can.
  Build it as a **report**, not as a social module.

---

## 8. Recommended next steps

1. **Turn existing backends into screens first** (cheapest wins): tickets,
   segments, automations recipes, purchase orders and suppliers, reconciliation.
2. **Fulfillment analytics v1 that beats theirs**: bottlenecks board, stage P90s,
   *configurable* SLA with breach reasons, live ops table, transitions audit,
   pick/pack score from real scan events. This closes MR-09, MR-12 and MR-16.
3. **Orders kanban + abandoned carts + COD/payment-due reminders.**
4. **Customer lifecycle journey + reorder-candidate segment + duplicate merge.**
5. **Salla connector** (market expansion), then **delivered-order ROAS report**.

Suggested way to track this: add these as new tasks under `ROADMAP.md` Section 19
or the backlog (Section 14), following the roadmap's own rule that new ideas
go to the backlog first. Nothing in this file has been added to the roadmap yet.

---

## 9. Not yet verified (follow-up when Nexus has data)
- Chart behaviour, drill-downs and real numbers (the workspace is empty).
- Customer 360 page content (needs a contact).
- Ticket create form fields, automation template fields, flow builder node types.
- Calls → Settings (rendered empty), Dashboard → Analytics tab (disabled in Modules).
- Whether the hidden Inventory / Shipping modules are functional (enabling them changes their settings, so it was not done).
