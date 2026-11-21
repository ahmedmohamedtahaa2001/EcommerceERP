# Competitor Analysis — Bosla (bosla.io)

> **Method.** Read-only review on 2026-11-18 of:
> 1. The public marketing site: homepage, `/ai-sales-agent`, `/pricing`,
>    `/shopify`, 5 use-case pages, 6 solution/SEO pages, `/about`,
>    `/case-studies`, `/security`, `/blog`, and all 22 FAQ answers.
> 2. The public **developer API reference** (`/developers`).
> 3. Bosla's **public live demo** (`bosla.io/demo`), which opens the real app
>    in a shared "Demo Seller" workspace. I opened every sidebar page and the
>    main sub-tabs. Nothing was created, saved, sent or connected.
>
> **Limits.** We have no account, and Bosla is invite-only ("no self-serve
> signup"). The demo workspace holds 9 sample orders and 4 customers, with no
> products, couriers or agents set up, so most screens show empty states. Their
> code and private APIs were not inspected. Bosla is unusually honest on its
> own site (every product page has a "what it doesn't do yet" section). Those
> admitted limits are quoted below and are the best map of where to beat them.

---

## 1. What Bosla is, in one paragraph

Bosla ("compass" in Arabic) is a Cairo-built (Maadi team, Heliopolis office)
**"ecommerce operating system and AI sales agent for Egypt and MENA."** The pitch
is: *"Your ads bring in messages. Who answers them?"* It's built for **COD stores
that sell inside chats**: Instagram and Facebook ads drive DMs, an **AI agent
answers in Egyptian dialect, checks live stock and places the order itself**,
every order is **confirmed on WhatsApp with Confirm / Cancel buttons**, confirmed
orders go **to Bosta in bulk**, and analytics show **"the money that really came
in"**: cash collected minus courier fees, cost of goods and your costs. They
claim 50+ stores (named: Sneakfix, OVRD, Beltoun, Elyosr). Their single case
study claims **returns down 23%** at Sneakfix.

**Compared with the others:**
- **Nexus** is a CRM and CS suite with an ops layer added on.
- **Bosla** is an AI chat-commerce product with a light ops layer (orders, simple stock, Bosta shipping, profit).
- **Ops Hub** is the ops and money system of record, with conversations on the side.

Bosla is the closest competitor to us in market (Egypt, COD, Bosta, Shopify) and
the furthest in centre of gravity (chat first vs. order and ledger first).

---

## 2. Positioning and messaging (how they sell)

- **Loss framing, in pounds.** The homepage walks through "your day without
  Bosla … and with it" for a store doing 2,000 orders a month, hour by hour:
  - **10:00** — an ad brings 340 messages in an hour. Moderators type "available? how much?" (−900 EGP). With Bosla, all 340 are answered in about 8 s and 41 orders are placed from chat.
  - **13:00** — 60 orders to confirm by phone, and half don't pick up (−1,500). With Bosla, WhatsApp confirmations: 48 confirmed, 7 cancelled before shipping.
  - **18:00** — 22 abandoned checkouts (−2,800). With Bosla, a reminder an hour later: 6 come back, 7,400 EGP recovered.
  - **21:00** — the customer refuses at the door and you pay shipping both ways (−3,100). With Bosla, cancellations in chat before shipping, and **returns by governorate** (Assiut 31%, Sohag 25%, Cairo 10%, Giza 8%) with the rule "refused twice → ask for a deposit."
  - **02:00** — post comments wait until morning (−2,700). With Bosla, an auto-reply under the comment plus a DM.
  - Total: **"EGP 330,000 lost every month"** (11,000 a day × 30). That is 16,000 EGP in moderator salaries, 1 in 4 COD orders returned, a 3-hour average reply time against a customer who leaves after 10 minutes, and **120 hours/month copying orders from chats into Shopify and the courier**.
- **"Not a chatbot that just replies. It works inside your store."** This
  agent-vs-chatbot contrast is on every page.
- **Egypt-native claims**: Egyptian dialect (and Franco, and English), COD,
  governorates and cities, built for volume, **billed in EGP on customers, not orders**.
- **"Follow one order"** walkthrough: Message (knows which ad) → Order (made
  from chat) → Confirm (WhatsApp buttons) → Stock (held at the right location,
  so the AI's number updates) → Ship (courier, label, status) → Money (real profit).
- **Sales motion**: everything says "Book a meeting." There's no self-serve
  signup; they set it up with you ("we look at your real messages and returns,
  work out what manual work costs you"). The live demo is their trial.
- **SEO and content engine**: a dedicated landing page per keyword ("AI customer
  service Egypt", "WhatsApp order confirmation", "Shopify COD confirmation",
  "EasyOrders automation", "Salla AI customer service", "ecommerce CRM Egypt" …)
  plus a blog with comparison posts ("Best AI customer service tools for Shopify
  2026 — Gorgias, SleekFlow, Respond.io, Intercom, Bosla").
- **Honesty as a sales tactic**: every page ends with "What it doesn't do
  yet … so you can rule it out in one minute instead of three calls."

---

## 3. Product map (from the live demo)

```
Dashboard
Work      Inbox · Orders · Shipping · Customers
Sell      Products (Catalog | Bundles | Costs) · Inventory (Stock | Changes | Locations) · Campaigns · Social
Automate  AI Agents (Agents | Flows | Needs you | Settings | What it knows) · Automations · Follow-ups
Insights  Analytics (Sales | Money | Profit | Returns | Customers | Chats) · Reports
Settings  Store: Store details · Orders · Shipping
          Channels: Connections · WhatsApp templates · Inbox · Saved replies · Campaigns
          AI: AI settings
          Workspace: General · People & roles · Teams · Billing & plan
          Account: Profile · Password & security
Global    ⌘K search · العربية toggle · notifications · Product tour
```

Note how the sidebar is grouped by **job** (Work / Sell / Automate / Insights)
rather than by module.

---

## 4. Module-by-module notes

### 4.1 Dashboard
- Greeting plus a status line ("Every customer has an answer. Nice.").
- **"Needs you now"**: To confirm · To ship · On hold, plus "Needs a person · Unanswered · AI is asking you."
- **"Bosla today"** since midnight; **"Your AI"** card (credits, "4 ways to improve it").
- **Setup checklist "Finish setting up — 1 of 9"**: connect store → connect a
  chat channel → store details → turn on AI agent → try your agent → get a
  confirmation template approved → turn on confirmations → connect Bosta → invite team.
- **"Answer next"**: customers waiting on you, longest wait first.
- Revenue with 7d / 30d / 90d / 12m ranges; "1 order with the courier".
- Built-in 7-step **product tour**.

### 4.2 Inbox
- One thread list across WhatsApp, Instagram, Messenger, TikTok DMs, Telegram (bot, Business, groups, channels).
- Smart filters: **Waiting on you · AI needs an answer · Needs a person · Waiting for the team · Urgent · High priority**.
- Each chat shows the channel, a **lead number**, a sales stage, labels, last seen, and an **AI on / off** toggle per chat.
- "AI is replying on this chat. Replying yourself turns the AI off for this chat." **A human reply claims the conversation automatically.**
- Chats are shared automatically between whoever is online; private notes; saved replies.
- Soft delete: deleted channels or conversations can be restored.

### 4.3 Orders
- KPIs: Total orders, Revenue, New, Confirmed (paid); **revenue by status**
  (Delivered, Shipped, Confirmed, New, On hold, Returned shown as negative).
- Simple status model: **New → Confirmed (paid) → Shipped → Delivered**, plus **On hold** and **Returned**.
- Columns: order, customer, phone, **channel**, **tags (cod / prepaid)**, items, total, **shipping (+ Add tracking)**, status, date.
- Bulk select → **resend the WhatsApp confirmation in bulk**.
- Orders come from the store platforms, the API, **chats (AI-made)**, or are typed in by hand for DM-only sellers.

### 4.4 Shipping, a "money chain" view of delivery
- KPI strip: **Needs you · On the way · With a rider now · Delivered · Cash with riders · Cash collected · Courier fees · "Bosta owes you now."**
- **"Orders to cash, step by step — See the money chain."**
- Tabs: **To ship** (confirmed orders: area as governorate · city, items, total, **"Collect 320"**, **waiting time in days**) · **Shipments** (total, shipped, delivered, cash with riders, problems; filter **Matched / Not matched** to orders) · **Pickups** (book a Bosta pickup) · Courier settings.
- Bosta: create parcels **in bulk** (or automatically on confirm), print labels, book pickups, and statuses flow back. ShipBlu: status only. Other couriers: none.

### 4.5 Customers (CRM-lite)
- One record per person, **matched by phone first, email second**, across channels and stores.
- **Customers vs. leads** toggle ("No orders yet" = leads); **Sales board** (a kanban of sales stages); priority and sales-stage filters; "Send a campaign" to a filtered list.
- Columns: case, name, labels, email, phone, orders, total spent, leads, last order, chat.
- **AI case notes**: after a chat ends, is handed over, or a trigger you describe happens ("the customer is angry"), the AI writes a short note: what they want, urgency, next step. Urgent and high-priority customers are flagged in the inbox and the list.
- Export to Excel with phone numbers kept intact.

### 4.6 Products
- **Catalog**: Active / Draft / Archived, brands, categories, add a product, **import from Excel**, or sync from the store.
- **Bundles**: "say what goes in each one — we'll tell you how many you can make" (stock derived from components). Their admitted gap: the bundle counter and the AI's stock number are still separate.
- **Costs**:
  - Per-product unit cost that is **effective-dated** ("counts from today, older orders keep the cost they had").
  - **Monthly business costs** with quick-add buttons: Salaries, Rent, Ads, **Courier fee, Packaging, Return shipping, Cash collection fee**.
  - Both feed the real-profit figure.

### 4.7 Inventory (simple)
- **On shelf / Held / Can sell** per product and per location ("Can sell is what customers and the AI can buy").
- Tabs: Stock · **Changes** (a movement log) · Locations · Stock settings ("New orders hold their items until they ship").
- "Counted / Not counted yet", plus "Start counting" (manual count entry).
- Shopify setting: **Shopify owns stock, or Bosla owns it and pushes it back.**
- Not visible: no receiving, POs, suppliers, putaway, bins, transfers UI, cycle counts or reorder.

### 4.8 Campaigns
- Bulk WhatsApp templates to past buyers, a filtered customer list, or an uploaded sheet (merged and de-duplicated).
- States: Draft, Scheduled, Sending, Paused, Completed, Failed, Cancelled.
- **A global stop button, quiet hours, and a daily limit "to protect your number."** Results show who replied and the orders that followed.
- Limit: **Egyptian numbers only** for bulk campaigns today.

### 4.9 Social
- Connect Instagram, a Facebook Page or a Telegram channel and see posts and comments.
- **Comment → public reply + private DM** with price and photo, written from a **one-line description per post and the products linked to it**. It never answers on posts you haven't described. It can also like every comment. Costs 1 AI credit per comment.

### 4.10 AI Agents (the core product)
- **Agents**: multiple agents per workspace (plan-limited), each switched on per channel.
- **Tools the agent holds, each toggled per agent**: search catalog (text,
  Arabic, English, **photo**); place order (in Shopify if every item is a Shopify
  item, otherwise as a Bosla order); look up an order (by number, name or the
  messaging phone); cancel or update status; know the customer (history, saved
  address); **read a photo** (match it to the catalog, ask when unsure);
  **voice-note transcription tuned to your product names**; answer from your knowledge.
- **Flows** (guided multi-step scripts, built from plain language "with AI · 1 credit"):
  templates for **Size chart + deposit** (send the chart → ask height and weight →
  take the address → wait for the deposit screenshot → place the order), **Where's my order?**, **Cancel an order (only before it ships)**.
- **Needs you (AI health)**: "4 things to fix for better AI answers", which
  detects missing store facts (shipping fees, payment methods, returns policy,
  delivery time) and explains the customer impact of each. It also tracks fixes applied or declined.
- **Settings**:
  - Answer comments.
  - **Close finished chats** automatically, at no credit cost.
  - **WhatsApp the owner when the AI needs an answer and nobody replies in Bosla within 3 minutes**, with a button that opens the chat.
  - More: take chats back from the team, strict photo matching, like comments, sales stages, AI reports.
- **What it knows**:
  - **Learned answers**: when the AI asks the team and someone ticks "remember this", the answer is kept in the FAQ.
  - **Ads bringing customers in**: every Meta ad that opened a chat. You describe what each ad shows, so «بكام؟» from that ad is read as a question about that product.
  - **Words your customers use**: a synonym map from customer words to products. Unknown words are raised in "Needs you".
  - **Product-type names** per country.
- **Brand voice as knobs, not an essay**: six sliders (formality, warmth, emoji,
  length …). Emoji default to off. **Up to 15 plain-language rules** that
  outrank the playbook but can never override real prices or policies.
- **Anti-hallucination rule**: prices, shipping, returns and payment come only from
  the store profile. If a fact is missing, the agent says so.
- **Explicit handover**: assigns a named teammate, badges the chat, sends a notification, and turns the AI off for that customer.
- **Egyptian dialect handling**: ة/ه, ى/ي, أ/ا spelling variants matched to
  product names; Arabic-Indic digits in phone numbers; a city typed where the
  governorate should be is moved to the right governorate; Franco and English mixed in.

### 4.11 Automations
- "When this happens, do that": triggers on order events (store-specific:
  EasyOrders created / status-changed, Shopify, Salla …) and chat events.
- Actions: a WhatsApp template with buttons, SMS, a tag, a shipping update, an internal action.
- Built-ins called out on the site: angry customer → mark "urgent"; **chat went
  quiet after the price → send an offer**; **order cancelled → items back to
  stock**; status change → message the customer.

### 4.12 Follow-ups (separate from automations, opinionated and pre-built)
1. **Asked, then went quiet**: the customer asked about price or shipping, got an answer, and never ordered.
2. **Order not confirmed**: resend the confirmation, with buttons that still work.
3. **Past buyers**: some days after delivery, ask for a review or a reorder. Once per order, at most once a month per customer.
Each starts counting only from the moment it's switched on.

### 4.13 Analytics
- Headline cards: **Net sales (after returns), Profit ("add your costs to see it"), Orders, Return rate.**
- Tabs:
  - **Sales**.
  - **Money**: cash collected, due to you (collected minus courier fees), Bosta owes you now, cash with riders, and the **"From orders to cash" chain**: Orders placed (YOUR ORDERS) → Delivered (COURIER) → Cash the courier collected (COURIER) → Courier fees (COURIER) → Due to you (BOSLA) → Product cost (YOUR COSTS) → Your business costs (YOUR COSTS) → **Real profit**. Each line is tagged with **where its number comes from**, and there's an explainer: "Why Shopify, Bosta and Meta show different numbers."
  - **Profit**: by product and governorate.
  - **Returns**.
  - **Customers**.
  - **Chats**: **"What the AI helped sell"** (orders from customers the AI replied to in the previous 7 days) and **"Where customers stop"**, a chat funnel by the furthest step each chat reached.
- Their admitted gap: analytics are **descriptive only**, with "no forecasts or recommendations."

### 4.14 Reports (question-framed, each exportable)
| Group | Report | The question it answers |
|---|---|---|
| Sales | Order register | "Give me every order, filtered, in Excel" (configurable columns; filters by store, status, **governorate**, payment, tags, total) |
| Sales | Sales summary | "What did we sell, and when?" |
| Sales | Product performance | "What sells — and what comes back?" |
| Operations | **Stuck orders** | "What is sitting still and costing me money?" |
| Operations | **Order confirmations** | "Who confirms our orders, how fast, and do they get delivered?" |
| Customers | Customer & lead register | "Who should I call today?" |
| Conversations | Team performance | "Who is carrying the work, and how fast?" |
| Conversations | Teams | "Which team sells, and which one is falling behind?" |
| Marketing | Campaign results | "Who got my campaign, and who didn't?" |

### 4.15 Settings highlights
- **Store details = the AI's knowledge base**, with a fill meter (0/8): country
  (14 MENA countries), where you sell (online store / physical shop / social DMs),
  about, phone numbers by purpose (orders, wholesale, complaints), social
  links, **branches**, working hours, and policies (**inspection before paying**,
  warranty, privacy, terms, deposits, custom orders, wholesale).
  - **"Fill from my store"**: AI reads your Shopify policies, your IG/FB auto-replies and your team's repeated replies, and fills only the empty fields.
  - **"Fill in with AI"** from a pasted bio or notes.
- Shipping: shipping fees **per governorate**, free-shipping threshold.
- WhatsApp templates: a builder with header image, buttons, live preview and
  placeholders (name, order number, items, shipping fee, total, **product photo
  as header**), submitted to Meta for approval. You can sync existing templates.
- People & roles: owner, admin, member, plus **custom roles that pick pages and actions** ("a CS seat sees the inbox, never your costs or exports"). Teams.
- Billing: prepaid wallet balance.

---

## 5. Integrations

| Type | Integrations | Notes |
|---|---|---|
| Chat | WhatsApp (official Meta Cloud API via **Embedded Signup**, your own number or a **Bosla-managed number** while you wait), Instagram (DMs + comments), Messenger (DMs + Page comments), TikTok (DMs only), Telegram (bot, Business, groups, channels), SMS | There's no unofficial bridge, and they stress "won't get your number banned" |
| Stores | **Shopify** (OAuth, full backfill + webhooks, catalog sync, write-back of cancel/tag, stock ownership switch, never marks paid), **WooCommerce**, **Salla** (import + webhooks, cancel writes back, AI orders stay in Bosla), **EasyOrders** (install link, new orders only, no cancel or tags write-back), **Vondera**, custom API, or **no store at all** | Each has an honest limits section |
| Couriers | **Bosta** (create in bulk, labels, pickups, status webhooks), **ShipBlu** (status only) | They admit other couriers aren't connected |
| AI | Bring your own **OpenAI key** on Scale and Business plans | The key is encrypted at rest |
| Shopify app | **Bosla One**, a separate app billed through Shopify: COD confirmation on WhatsApp (no number needed), **abandoned-cart recovery that detects silence** (Shopify has no abandoned-checkout webhook; one reminder per checkout, off by default, with the product image), and a **post-confirmation cross-sell** ranked from the store's own co-purchase history, added to the same parcel | Shares a backend with Bosla |

---

## 6. Developer API (public reference at `/developers`)

- Base URL `https://api.bosla.io/api/v1/external`, header `x-bosla-api-key: bsk_…`.
- **Scoped, named keys** (`orders:read`, `orders:write` including read, …), shown once and stored as SHA-256 hashes.
- **Rate limit: 120 requests/minute per workspace**, shared across keys, plus a **monthly write allowance** per plan.
- Conventions: UUID ids, ISO-8601 UTC times, **money as a plain number in the record's currency (950 EGP = 950, not piastres)**, `null` means unknown and never zero ("null stock means not tracked"). Additive-only changes.
- Resources:
  - **Orders**: list, get, create or upsert (by `externalId`), set status, **confirm, unconfirm**, cancel, add or remove tags.
  - **Products**: list, get, upsert, edit, **set stock**, archive.
  - **Customers**: list, get (read-only; "customers come from orders").
  - **Webhook endpoints**: list event types, CRUD, **rotate the signing secret**, **send a test event**, **list deliveries, retry a delivery**.
- Events: `order.created / updated / status_changed / cancelled`, `product.created / updated / deleted`, `customer.created`.
- Signed payloads, retries, an "avoiding loops" guide, and outgoing webhooks are **blocked from private networks** (SSRF protection).

---

## 7. Pricing (EGP, monthly; "limited offer" prices shown with the list price)

| Plan | Price | Active customers / mo | Accounts | Seats | AI credits | AI agents | SMS |
|---|---|---|---|---|---|---|---|
| Pro | 3,500 | 1,000 | 2 | 3 | 4,000 | 2 | 500 |
| Growth (most popular) | 5,900 (list 6,900) | 5,000 | 4 | 4 | 20,000 | 3 | 1,500 |
| Scale | 9,900 (list 11,000) | 11,000 | 6 | 20 | 40,000 | 5 | 3,000 |
| Business | 15,000 (list 18,000) | 20,000 | 12 | 30 | 70,000 | Unlimited | 4,000 |

- **Value metric = monthly active customers talked to. Orders are unlimited** on
  every tier, and confirmations are "system messages" that don't count, so
  "switching confirmations on never raises your bill."
- Every plan includes: unlimited orders, messages and knowledge files; WhatsApp
  automations from a Bosla number or your own; IG comment replies and auto-DM; all store
  connectors; analytics, profit and reports; leads and AI insights; developer API and webhooks; interactive buttons.
- Overage from a **prepaid wallet** (nothing is charged unless you top up):
  1.5 EGP per extra active customer, 0.5 per AI credit, 1.5 per WhatsApp automation message (Bosla number), 1.25 per SMS,
  200 per extra seat a month, 500 per extra channel a month.
- AI credits are spent on replies, photo and voice reading, AI-placed orders,
  product keywords, insights and comment replies. Scale and above can **bring their own OpenAI key** so those don't count.
- A plans calculator ("we size a peak month against the real limits"), plus a Custom plan.

---

## 8. Security posture (as published)
Workspace isolation at the data layer; TLS; **AES-256-GCM** for stored
credentials (WhatsApp, Shopify, courier, OpenAI keys); bcrypt passwords;
SHA-256 API key hashes; **MFA** and Google sign-in; owner / admin / member and custom roles;
a password change signs the user out everywhere; inbound webhooks verified by
signature or per-workspace token; outbound webhooks signed and SSRF-blocked;
**Bosla staff actions inside a workspace are audit-logged**; soft deletes.
They also publish GDPR, data-processing, cookie, privacy and terms pages.

---

## 9. Their own admitted gaps (quoted or paraphrased from their site)
1. **Only Bosta ships from inside Bosla**; ShipBlu is status-only and other couriers aren't connected.
2. **Returns are partial**: "a full returns workflow — RMA numbers, reverse pickups, refund processing — is not built; refunds stay in Shopify." (The returns page does mention creating Bosta return pickups.)
3. **Analytics is descriptive**: "not forecasts or recommendations."
4. **Bundle stock and the AI's stock number are two different numbers.**
5. The agent **doesn't book the courier itself** and **doesn't make outbound calls**.
6. **TikTok comments** aren't connected.
7. **Egypt-only pieces**: bulk campaigns accept only Egyptian numbers, Cairo-time analytics, per-governorate shipping, Egyptian-dialect AI (no Saudi or Gulf dialect yet).
8. **Salla**: AI-taken orders are not written into Salla. **EasyOrders**: no history import, no cancel or tags write-back.
9. **No self-serve signup.**
10. Inventory has no visible receiving, purchasing, putaway or warehouse-transfer workflow.

---

## 10. What Bosla does better than Ops Hub

| Area | Bosla | Ops Hub today |
|---|---|---|
| **AI sales agent** | Takes orders in chat with live stock, photo matching, voice notes, Egyptian dialect, explicit handover, learned answers | `agents` page and `playbooks` planned (P4); no customer-facing agent |
| **WhatsApp order confirmation** | Template with buttons; tap → confirm or cancel, write-back to Shopify; follow-up resend; bulk resend; a confirmations report | COD confirmation is in P2 scope; no WhatsApp button flow visible in the web app |
| **Unified inbox** | Live and polished: smart queues, per-chat AI toggle, auto-claim on human reply | `inbox` module in the API; **no web page** |
| **Money chain UX** | "From orders to cash" with source tags per line, "Bosta owes you now", cash with riders | We **have the stronger data** (COD reconciliation gap MR-10, settlements, reconciliation), but no single "orders → cash → profit" screen |
| **Real profit** | Effective-dated product costs + monthly business costs (salaries, ads, packaging, return shipping, COD fee) → profit by product and governorate | Landed cost and accounting export exist; there's no "my costs" screen and no profit-by-governorate view |
| **Follow-ups** | Three opinionated, pre-built sequences | `automations` backend; no UI, no pre-built sequences |
| **Onboarding** | 9-step setup checklist, product tour, "Needs you" AI health, "Fill from my store" with AI | No guided onboarding |
| **Ad → chat → order attribution** | Knows which Meta ad started a chat; "what the AI helped sell"; chat funnel "where customers stop" | None |
| **Social comments → DM** | Auto-reply under the comment plus a private DM | None |
| **Store integrations breadth** | Shopify, WooCommerce, Salla, EasyOrders, Vondera, custom, none | Shopify + connectors |
| **Pricing model** | EGP, customer-based, unlimited orders, prepaid wallet, plan calculator | Not defined publicly |
| **Developer polish** | Test event, delivery list, retry delivery, secret rotation, scoped keys, published reference | API keys + OpenAPI + outbound webhooks (similar core); check for test, retry and rotation endpoints |
| **Marketing site** | Loss-framed ROI story, SEO pages per keyword, honest limits sections | n/a |
| **Navigation** | Sidebar grouped by job (Work / Sell / Automate / Insights), ⌘K search | Module-based |

---

## 11. What Ops Hub does better than Bosla (our moat, so protect it)

| Area | Ops Hub | Bosla |
|---|---|---|
| **Inventory depth** | Stock ledger, reservations, availability, adjustments, **transfers**, locations, **receiving with PO match, putaway, cycle counts** | On shelf / Held / Can sell plus manual counts |
| **Purchasing** | **Purchase orders, suppliers, supplier scorecards, reorder engine, landed cost** | None |
| **Returns** | Fashion return policy, **exchange-first offer**, standard reasons, returns service (MR-01..04) | Admits no RMA or refund workflow |
| **Money correctness** | **Integer minor units** (piastres), COD reconciliation gap, settlements, daily reconciliation, accounting export | Money as plain floats in the API ("950 not piastres") |
| **Reliability** | Idempotency keys on every write, transactional outbox, **DLQ replay**, duplicate-order detection, full audit of every state change | Audit only for "Bosla staff actions"; idempotency not documented |
| **Order lifecycle** | Full state machine + exception queue + Bosta exception-code routing + exception SLA | 6 flat statuses |
| **Warehouse ops** | Scan-validated packing (MR-14), pick lists (MR-13), handover manifest (MR-15), per-worker metrics (MR-16) | None (they're not in the warehouse) |
| **Couriers** | Bosta + carrier webhooks; Posta and J&T planned; a generic HTTP carrier adapter | Bosta only for shipping |
| **Delivery analytics** | Cycle KPIs order → handover → delivered (MR-09), delivery dashboard | Shipment counts only |
| **Public tracking page** | `/track` | Not visible |
| **Risk scoring** | `risk` module (COD risk score) | Rule of thumb only ("refused twice → ask for a deposit") |

**Positioning takeaway:** Bosla owns *the front of the order* (message →
order → confirmation). We own *the back of the order* (stock → pick/pack →
courier → cash → reconciliation). The winning move is to **take their best
front-of-order features into an ops-grade core**, not to become a chat tool.

---

## 12. What we're missing and should copy (prioritised)

Legend: 🟥 high value, fits our scope · 🟧 medium · 🟩 low or out of scope.

### 12.1 Money and profit (we have the data, so build the view)
- 🟥 **"From orders to cash" money chain screen**: placed → delivered → cash
  collected → courier fees → due to you → product cost → business costs → real
  profit, **each line labelled with its source** (your orders / courier / costs).
  It plugs into our COD reconciliation (MR-10), settlements and reconciliation modules.
- 🟥 **"Courier owes you now"** and **"cash with riders"** KPIs on the delivery dashboard (MR-12).
- 🟥 **Business costs screen**: monthly costs with quick-add buttons (salaries, rent,
  ads, courier fee, packaging, return shipping, COD collection fee) plus
  **effective-dated product unit costs**, giving **profit per order, product and governorate**.
- 🟥 **Returns and profit by governorate**, plus a rule suggestion ("refused twice → ask for a deposit"). We have `geo` and `risk` modules to feed it.
- 🟧 An explainer: "why Shopify, Bosta and Meta show different numbers."

### 12.2 COD confirmation and follow-ups (front of the order)
- 🟥 **WhatsApp confirmation with Confirm / Cancel buttons** → order state machine
  transition, write-back to Shopify, an unconfirmed list, bulk resend, an automatic
  follow-up if there's no tap, and an SMS fallback. Confirmations should **not count** toward any usage metric.
- 🟥 **Order confirmations report**: who confirms, how fast, and whether confirmed orders get delivered (confirmation → delivery rate).
- 🟥 **Pre-built follow-ups**: unconfirmed order, past buyers (review or reorder, once a month max), asked-then-went-quiet.
- 🟧 **Abandoned checkout recovery that detects silence** (Shopify has no abandoned-checkout webhook): one message per checkout, off by default, with an opt-out.
- 🟧 **Post-confirmation cross-sell** ranked by co-purchase history and added to the *same parcel* before shipping. We own the pick list, so we can do this safely.
- 🟧 **"Order cancelled → items back to stock"** as an explicit, visible automation (our reservations already release stock; surface it).

### 12.3 Shipping UX
- 🟥 **"To ship" queue** showing area (governorate · city), "Collect X EGP", and **days waiting**, with **bulk create to Bosta** and bulk label print.
- 🟥 **Shipments "Matched / Not matched"** reconciliation of courier shipments to orders.
- 🟧 **Book a Bosta pickup** from the app.
- 🟧 Auto-create the shipment on confirmation (a per-tenant setting).

### 12.4 Reports framed as questions
- 🟥 Rebuild `ReportsPage` as a **question-led report library** (Stuck orders,
  Order confirmations, Product performance with returns, Customer & lead register
  "who should I call today?", Team performance), each with configurable
  columns, filters (governorate, payment, tags, store) and Excel export.
  The `reports` and `exports` modules already exist.

### 12.5 Onboarding and product UX
- 🟥 **Setup checklist on the dashboard** (connect store → connect Bosta → set
  shipping fees → invite team → …) with progress "n of 9".
- 🟥 **"Needs you now"** dashboard block: to confirm, to ship, on hold, exceptions, longest-waiting first.
- 🟧 **Sidebar grouped by job** (Work / Sell / Automate / Insights) and **⌘K global search**.
- 🟧 An in-app **product tour**.
- 🟧 **Store details as one profile** (policies, shipping per governorate,
  inspection-before-paying, branches, working hours), feeding the tracking page,
  notifications and, later, any AI agent. Includes **"Fill with AI"** from pasted text.

### 12.6 Customers and CRM
- 🟥 **Identity resolution by phone (E.164) first, email second** across stores
  and channels into one customer record. We already normalise to E.164; make
  merging explicit and visible.
- 🟧 **Customers vs. leads** toggle and a simple **sales board**. The `leads` module and MR-05 exist.
- 🟧 **Custom roles that choose pages and actions** ("CS sees inbox, never costs or exports").

### 12.7 AI agent (bigger bet, aligned with P4)
- 🟧 Start with **internal AI** on our data before a customer-facing bot:
  "Needs you" health checks (missing shipping fees or policies), **stuck-order explanations**, and later forecasts and recommendations.
  Bosla admits it has no forecasts, so this is open ground.
- 🟧 If we build a customer-facing agent, copy their safety design:
  - **Tools toggled per agent**: search catalog, place order, look up order, cancel only before it ships.
  - **Facts only from the store profile**, never invented.
  - Up to 15 plain rules that can't override prices.
  - Explicit handover to a named person; a **human reply turns the AI off for that chat**.
  - **Owner WhatsApp ping if nobody answers in 3 minutes.**
  - Learned answers kept only after "remember this."
  - A synonym map (customer words → products) and **Arabic spelling-variant matching** (ة/ه, ى/ي, أ/ا) and Arabic-Indic digits.
  - A governorate inferred from the city.
- 🟩 Instagram and Facebook comment → DM auto-reply, ad-to-chat attribution, chat funnel. These only matter once we own the inbox.

### 12.8 Integrations
- 🟥 **EasyOrders** and **Salla** connectors. EasyOrders is big in Egypt and Bosla documents its limits (new orders only, no cancel write-back), which is a ready spec.
- 🟧 **WooCommerce** and **Vondera**.
- 🟧 **ShipBlu** status webhooks. We already have a generic HTTP carrier adapter.
- 🟧 Shopify **"who owns stock"** switch (Shopify vs. Ops Hub as source of truth). This aligns with ROADMAP Section 18 (single source of truth).

### 12.9 Developer platform
- 🟧 Webhook **send test event, list deliveries, retry delivery, rotate secret**,
  and **SSRF blocking** on outbound webhooks. Check `webhooks/outbound-service.ts` for parity.
- 🟧 A published **rate limit** plus a **monthly write allowance per plan**.
- ✅ Keep our integer minor units. Their plain-number money is a weakness, not something to copy.

### 12.10 Go-to-market (not code, but worth noting)
- 🟧 An **ROI story in pounds**, using our own strength: "inventory you can't find",
  "COD cash you can't reconcile", "returns by governorate", "orders stuck at the courier."
- 🟧 **Pricing on a value metric that doesn't punish volume** (Bosla: customers, not orders). For an ops system, consider orders shipped, warehouses or seats, and decide deliberately.
- 🟧 SEO landing pages per job ("Bosta COD reconciliation", "Shopify inventory Egypt", "warehouse pick and pack Egypt").
- 🟧 Honest "what it doesn't do yet" sections. They build trust and cut wasted sales calls.

---

## 13. Bosla vs. Nexus vs. Ops Hub (one-glance)

| Capability | Bosla | Nexus | Ops Hub |
|---|---|---|---|
| AI agent that takes orders in chat | ✅ strongest | ✅ (AI order creation setting) | ❌ |
| WhatsApp COD confirmation buttons | ✅ | ✅ (automation recipe) | 🟡 planned |
| Unified inbox | ✅ | ✅ (+ calls, email) | 🟡 backend only |
| CRM depth | 🟡 lite | ✅ strongest | 🟡 backend (crm, segments, leads) |
| Fulfillment analytics / pick-pack | ❌ | ✅ | ✅ strongest (scan-validated) |
| Inventory depth | 🟡 basic | 🟡 hidden module | ✅ strongest |
| Purchasing / suppliers | ❌ | ❌ | ✅ |
| COD money chain / reconciliation | ✅ best UX | ❌ | ✅ best data, 🟡 UX |
| Profit after costs | ✅ | ❌ | 🟡 landed cost only |
| Returns workflow | 🟡 | 🟡 | ✅ |
| Couriers | Bosta (+ShipBlu status) | AWB printing | Bosta (+ Posta, J&T planned) |
| Store connectors | Shopify, Woo, Salla, EasyOrders, Vondera | Shopify, Salla | Shopify |
| Public API + webhooks | ✅ polished | 🟡 | ✅ |

---

## 14. Not verified (follow-up)
- Real behaviour under data (the demo has no products, agents or couriers connected).
- The automation builder's trigger and action list (I didn't open "New automation" to avoid creating anything in a shared demo).
- The Sales and Customers analytics tabs (a tab click landed on the Customers page instead).
- The People & roles permission matrix, Billing, the Orders settings page.
- Bosla One (Shopify app) behaviour inside a real Shopify admin.
