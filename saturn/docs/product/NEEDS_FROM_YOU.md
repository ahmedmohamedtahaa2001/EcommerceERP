# What I need from you

Things only you can do: accounts, keys, decisions and settings outside the code.
Each item says why it matters and exactly where to put the value. **Never paste
keys or passwords into chat or into a file in the repo** — enter them on the
screen named, or in the server's environment file on the production machine.

_Updated 2026-11-16 with everything collected during the audit and the manager-request work._

## 1. Security — do these first (blocking)

- [ ] **Rotate the leaked secrets.** An old `.env.local` with the Supabase
  service-role key, database URL, `JWT_SECRET` and `API_SECRET` was committed
  in the past. Generate new values in Supabase (if still used) and for every
  secret, and use only the new ones in production.
- [ ] **Rotate the Google GenAI key in `genz-portal`.** `genz-portal/.env` holds
  a live-looking `GOOGLE_GENAI_API_KEY` and that file is tracked in the nested
  `genz-portal` git repository. Create a new key in Google AI Studio, revoke the
  old one, and then remove `.env` from that repository's history (for example
  with `git filter-repo`). Do not commit the new key.
- [ ] **Generate a new Bosta API key** in Bosta's dashboard (Settings → API
  Integration), because the current one was shared in a chat. Paste it on
  **الربط مع الأنظمة → Bosta**.
- [ ] **Rotate the Shopify client secret, access token and owner password written in
  `saturn/docs/shopify-connection.md`** (git-ignored, but plain text on disk). Create a
  new client secret in the Shopify Dev Dashboard, have the platform admin save
  it in SATURN, change the password, then delete the old values from that file.
- [ ] **Apply three migrations to the live database before pushing
  `feature/data-architecture`:** `20261221000100_pending_writes_lifecycle.sql`,
  `20261221000200_integration_inbox.sql`, `20261221000300_search_trigram_indexes.sql`
  (say "migrate live" and I will run them and check the result).
- [ ] **Later, for Odoo and Meta Ads (design only for now):** an Odoo plan
  that includes the external API plus an API key for a dedicated user; a Meta
  system-user token with `ads_read` for the ad account.
- [ ] **A server with a public HTTPS address** for the ERP (a domain name you
  control plus a small VPS). Shopify and Bosta cannot send updates to a
  computer on your desk.

- [ ] **Choose the WhatsApp provider.** Recommended: Meta's official service. OpenWA
  only with a number you can afford to lose. Setup: `docs/integrations/whatsapp-cloud.md`
  and `docs/integrations/openwa.md`. Both still need a first try with a spare number.
- [ ] **Before you publish automation flows that write to customers:** connect
  WhatsApp (Credentials page) and have the message templates approved by Meta.
  Without a template, only customers who wrote in the last 24 hours can be reached.
- [ ] **Decide who may get cart reminders** (Automations → Abandoned carts): only
  who agreed, or everybody who has not refused. Shopify's consent is for SMS, not
  for WhatsApp by name; ask a lawyer if unsure. Then have the cart template approved.
- [ ] **Decide how long message texts are kept** (Automations → Sending rules). Until
  then nothing is deleted.
- [ ] **An outside watcher** (any uptime service) for the address `/healthz`: SATURN
  can't tell you that SATURN itself is down.
- [ ] **Decide which flow goes first.** Suggested: "Customer who often refuses";
  it sends nothing to customers.

## 2. Production environment variables (server environment file)

Set these on the production server only. The app refuses to start in production
if a carrier key or base URL is missing (`integrations/carrier-config.ts`).

- [ ] `NODE_ENV=production`
- [ ] `DATABASE_URL`, `REDIS_URL` — the production database and Redis.
- [ ] `BOSTA_API_KEY`, `BOSTA_BASE_URL`, `BOSTA_WEBHOOK_SECRET` — from Bosta.
- [ ] `POSTA_API_KEY`, `POSTA_BASE_URL`, `POSTA_WEBHOOK_SECRET` — **only if you use Posta.**
- [ ] `JT_API_KEY`, `JT_BASE_URL`, `JT_WEBHOOK_SECRET` — **only if you use J&T.**
- [ ] `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM` — for email notifications (optional).
- [ ] `APPROVAL_THRESHOLD_MINOR`, `PO_APPROVAL_THRESHOLD_MINOR`,
  `REFUND_APPROVAL_THRESHOLD_MINOR` — amounts above which a second person must
  approve (in piastres, e.g. 100000 = 1,000 EGP). Choose these values.
- [ ] `VOLUME_CAP_PER_HOUR`, `BOSTA_SYNC_MINUTES` — optional tuning.
- [ ] **Do not set** `SANDBOX_RESET_ENABLED` in production. It must stay unset there.
- [ ] **Do not set** `DEMO_EMAIL` / `DEMO_PASSWORD` in production. The demo seed refuses to run in production.

## 3. Business settings to enter in the app (after the first login)

These live in tenant settings, not in code. Enter them on the screens or with the
settings endpoint (`PUT /v1/settings/operations/<key>`).

- [ ] **Return policy** (`returns.policy`): the return window in days (today 14)
  and the list of final-sale SKUs. Confirm the window with your business.
- [ ] **Lead routing** (`leads.routing`): which membership role takes leads
  (today `sales_agent`) and which agents are off shift.
- [ ] **Handover cutoff** (`warehouse.handoverCutoff`): the time each day by which
  parcels must leave the warehouse (today `18:00`). Note: this is compared in
  UTC for now; see decision 4.4.
- [ ] **Delivery escalation** (`delivery.escalateAfterAttempts`): how many failed
  attempts before a delivery exception is escalated (today `2`).
- [ ] **Team roles**: create staff accounts and assign roles at `/users`
  (sales, warehouse, support, finance, and so on).

## 4. Decisions

- [ ] **Deposits: when to switch them on** (Money → Costs). Today an order with a deposit is refused by SATURN and its parcel is made by hand. Built as the
  safest choice until you say otherwise: a deposit does not replace the confirmation call; a deposit kept after a refused parcel is not counted as income;
  SATURN never gives money back by itself.
- [ ] **Older orders than 60 days:** give the Shopify app the right `read_all_orders` (Shopify has to approve it), if you want them in SATURN.
- [ ] **Shopify webhooks version:** choose 2026-07 in the app's settings at Shopify.

- [ ] **Save the je-x-store link once (platform screen)** so Shopify sends
  SATURN the `app/uninstalled` webhook. Nothing needs changing: open the
  business, press save. Links saved from now on register it by themselves.
  (Added 2026-12-19, see `docs/architecture/shopify-app-lifecycle.md`.)

- [ ] **4.1 Should Shopify orders be validated automatically when they arrive?**
  Today an order only follows its Bosta delivery after someone validates it
  (that step reserves stock). (Also in the roadmap as I-07.)
- [ ] **4.2 Public order tracking.** The tracking page at `/v1/tracking` lets
  anyone look up an order by order number and phone, across all businesses on
  the system. Pick a fix: (a) a tracking link with a random token in it, or
  (b) lookup restricted to one business plus a second check, or (c) keep it as
  is for now. The code change depends on your choice.
- [ ] **4.3 Shipped on handover or on Bosta's word?** When a parcel is scanned at
  the courier handover, should the order become `shipped` in the ERP, or should
  it wait for Bosta's status update (the current behaviour)? (Roadmap MR-15.)
- [ ] **4.4 Time zone for the handover cutoff.** Egypt is UTC+2. Should the
  cutoff and daily reports use the business's time zone (Africa/Cairo)? Currently
  they use UTC.
- [ ] **4.5 Exchange price difference.** When a customer exchanges for a more
  expensive item, do you collect the difference (payment link or COD), or give
  the cheaper item back as store credit? The system reserves stock but does not
  yet charge or credit the difference. (Roadmap MR-03.)
- [ ] **4.6 Who can export and view reports?** The reports page no longer checks
  the `reports:write` permission. Decide which roles may export reports.
- [ ] **4.7 Which roles see the Performance page?** Today it needs `reports:read`
  (owner, manager and finance). Confirm that is what you want.
- [ ] **4.8 Node version.** CI uses Node 22, `saturn/package.json` says `>=20`,
  and `.nvmrc` says 24.22.1. Pick one (recommend 24.22.1) and tell me; I will
  align the other two.
- [ ] **4.9 Database and stack.** The repo still contains both Supabase and
  Firebase files (`SUPABASE_SCHEMA.sql`, `SUPABASE_COMPLETE_SCHEMA.sql`,
  `.env.firebase.example`, and others), and the ERP runs on Postgres. Confirm
  that Postgres (saturn) is the only system in use, so I can archive the rest.
- [ ] **4.10 Do not run `CLEANUP_PROJECT.sh`** until 4.9 is decided. It deletes
  `SUPABASE_SCHEMA.sql` and `SUPABASE_RLS_POLICIES.sql`.
- [ ] **4.11 Where should `genz-portal` live?** It is a separate project with its
  own git repository, and the root `.gitignore` ignores `/genz-portal/`. Keep it
  inside this repo, move it to its own repo, or retire it?
- [ ] **4.12 Five web screens are unfinished.** `ApiKeysPage`, `CustomersPage`,
  `SettingsPage`, `DashboardKpis` and `TrackPage` were rewritten but do not
  compile (40 type errors). I need to know, for each: which roles may see it,
  and which API it should call. Tell me, or send me the intended design.
- [ ] **4.15 Manufacturing: before going live.** The migrations
  `20261214000100_manufacturing_core.sql` and
  `20261215000100_manufacturing_materials.sql` and
  `20261216000100_manufacturing_cutting.sql`,
  `20261217000100_manufacturing_floor.sql`,
  `20261218000100_manufacturing_workforce.sql` must be applied to the live
  database *before* the manufacturing code is deployed (I will ask before
  doing it). Before that, one read-only check on the live data: that no
  existing SKU starts with `MAT-` (that prefix is now kept for factory
  materials) and that every product's kind is `simple` or `bundle`.
- [ ] **4.16 Manufacturing: questions about the factory** (they shape phases 2–6,
  see `docs/plans/2026-12-14-manufacturing.md`):
  1. Cutting: do you plan lays/markers in CAD (which program, what does it
     export), or by hand? How many plies per lay, and is each fabric roll
     tracked separately (shade, width, length)?
  2. Sewing: one line per order, or several lines sharing an order? Do you
     count by bundle (how many pieces per bundle)?
  3. Washing: which recipes (stone, enzyme, bleach…), and do they change the
     size or need a re-check after?
  4. Printing and embroidery: before sewing (on cut panels) or after (on the
     garment)? In house or outsourced?
  5. Materials: where are fabric and trims stored, and in which units do you
     buy and use them (meters, kilos, rolls)?
  6. Subcontractors: what do they receive (cut panels, garments, fabric), and
     how are they paid (per piece, per batch)?
- [ ] **4.14 Automatic status for the warehouse "packed" step.** Should an order
  move to a "packed" status in the ERP, or stay "validated" until handover?

## 5. Accounts and access (you create these, then give me the details securely)

- [ ] **WhatsApp Business API account** (Meta), if you choose Meta.
- [ ] **SMTP account** for email (any provider), for the `SMTP_*` variables above.
- [ ] **Shopify**: store address (`your-store.myshopify.com`) and the Client ID
  and Client secret from an app created in the Shopify Dev Dashboard and
  installed on your store.
- [ ] **Shopify app access for two-way order edits**: in the Dev Dashboard, give
  the app the `write_orders` and `write_order_edits` scopes and reinstall it on
  the store. Without them, address and item changes made in SATURN wait in the
  sync's queue with the error Shopify gives, and are not lost.
- [ ] **Shopify SKU check**: make every product's SKU in Shopify identical to the
  ERP's SKU, before the first import.
- [ ] **Bosta webhook**: after the server is live, set the webhook in Bosta's
  dashboard (Settings → API Integration → Set Up Your Webhook) with the URL, key
  name and value shown on the Bosta card.
- [ ] **Bosta documentation or sandbox access** for the exception codes
  (roadmap MR-11). The delivery-exception routing cannot go live until those codes
  are checked against Bosta's real documentation.
- [ ] **Google AI Studio** account, only if `genz-portal` stays in use (see 1 and 4.11).

## 6. Data you need to provide

- [ ] **Your product list with barcodes.** Every product variant needs a unique
  barcode for warehouse scan packing to work (today 19 variants in the local
  database have none). Send a spreadsheet, or import through the product import
  screen.
- [ ] **Your governorate and delivery coverage** for Bosta, if it differs from
  the list in the system.
- [ ] **Opening stock** per warehouse location, if you start with stock already on
  the shelves.

## 7. Git and review (decide when you are ready)

- [ ] **Review the uncommitted work.** About 170 changes are in the working tree,
  including the manager-request features and the audit fixes. Tell me how to
  group them into commits (one per feature, as the roadmap asks), and whether to
  push the branch `feature/manager-requests-mr`.
- [ ] **Merge decision.** Confirm which branch is the one to deploy, and whether
  `main` should receive it.

## 8. Decisions for the operations release (2026-12-29)

- [ ] **Let the impact queries run on the live database** (read-only: counts, sums and order ids). See `docs/releases/production-impact-queries.sql`.
- [ ] **Approve the release** after reading the result: backup, 10 migrations, then a push to `main` (which deploys). See `docs/releases/SATURN_MADAR_INSPIRED_RELEASE_REPORT.md`.
- [ ] **One maker of parcels.** Bosta's Shopify app can send all new orders by itself. If SATURN creates parcels, turn that off; otherwise create none in SATURN.
- [ ] **Ask Bosta support:** what happens when the same `uniqueBusinessReference` is sent twice, and how soon a new parcel can be found by search?
- [ ] **A preview environment**, so a release can be tried before it is live. Today there is none.
- [ ] **One real Bosta statement** (names and phones removed) **and the transfer receipt for the same period**, with delivered, refused and open parcels. Imports stay blocked until its columns are understood. See `docs/architecture/COD_AND_COURIER_FEE_SEMANTICS.md`.
- [ ] **Bosta paging**: ask Bosta how to read deliveries older than the newest 50.
- [ ] **The 71 shipped orders with no shipment**: who will check them after the release?
- [ ] **Who sees what**: should finance see product names, and should viewers and finance see phone numbers?
- [ ] **Arriving goods**: should goods waiting to be shelved count as sellable? Today they lower the sellable number.

## 9. Access rules (2026-12-30)

- [ ] **Look at Team → Access rules** after the release and decide when to switch.
- [ ] **Say who gets which new role:** Customer Service, Supervisor, Finance Manager, Procurement. Nobody is moved by itself.
- [ ] **Set the approval limit** for supplier bills. While it is empty, you approve every bill yourself.
- [ ] **Month closing:** on which day does a sale count, and how does cash on delivery count before the courier pays? Nothing is built until you say.
