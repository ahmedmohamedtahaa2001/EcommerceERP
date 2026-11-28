# 09 — Operix vs Nexus: what we took and built (2026-11-21)

Source: `compatators/nexus.md`. Nexus is a conversations and marketing tool
with a fast-moving fulfillment module. We took the 🟥 items that fit a system
of record and built them on our real data. Several go further than Nexus does
today; theirs admit "proxy" packing times, heuristic exceptions, and an SLA
that isn't configurable yet ("V2").

## Built

| Nexus gap (§7) | What Operix now has |
|---|---|
| Bottlenecks board (7.1) | `/fulfillment` → **Bottlenecks**: 7 stuck-work cards (awaiting confirmation, picking not started, picking, awaiting label, awaiting packing, awaiting courier handover, in transit) plus open issues. Each card shows count, number over SLA, oldest order and age, average delay, and the **next action**. Clicking a card filters the live table. |
| Stage timings P50/P90 + reopened (7.1) | **Step timings** from *real* events: confirmation, pick start and end from pick scans, label, **pack from scan-validated pack records**, ship, deliver. Avg / P50 / P90 per step and for the full cycle, plus the number of reopened orders. |
| Configurable SLA with breach reasons + CSV (7.1) — Nexus hasn't shipped this | Hours per stage, **with per-channel overrides**, edited on screen (owner). Every breached order lists its stage, the reason and the hours over the limit. A **CSV** is ready for Excel in Arabic. |
| Live operations table (7.1) | Every open order: stage, step age, total age, items, channel, **risk tier**, SLA verdict. |
| Picker / packer productivity with formula (7.1) | Picker score `orders×10 + units×0.5 − pack errors×3 − missing units×2`, **shown on screen**. Packer time is **real** (last pick → pack scan), not a proxy. |
| Transitions audit (7.1) | Every status change: who, their **role**, source, when, **time spent in the previous status**. Exports to CSV. |
| Orders kanban with item / address problem lanes (7.2) | `/orders/board`: New, **Item problem**, **Address / phone problem**, On hold / other, Preparing, Shipping, Delivered (last 3 days). A problem only holds back orders that haven't left the warehouse. |
| Lifecycle journey with thresholds (7.3) | `/customers/insights`: New, First-time, Repeat, VIP, At risk, Lost, Recovered, from **delivered** orders, with owner-set thresholds. |
| Segment templates: Reorder candidates, High-value inactive, Command Center (7.3) | Ready-made lists **Contact today** (with the reason per customer), **Due to reorder**, **High-value gone quiet**. Each exports to CSV. |
| Fix duplicates (7.3) | Duplicate finder (same email, or same name and street). **Merge** moves every row that points at the duplicate, discovered from the database itself so future tables are covered, then deletes the duplicate. Owners and managers only, audited. |
| Tickets UI + CS manager metrics (7.4) | `/support`: tickets in SLA order with customer and order, conversation, customer reply vs **internal note**, status (open / assigned / pending / waiting / resolved / closed) and priority. Metrics: **first response P50/P90**, **resolution P50/P90**, **first-contact resolution** (reopens tracked), backlog, SLA breached and at risk, oldest unanswered, per agent. |
| Recipe automations incl. payment / COD due reminder (7.5), with a run inspector (🟧) | `/automations`: order confirmed, order shipped (with tracking number), **have the cash ready** (COD out for delivery; skipped when prepaid), refusal alert and return alert to the team on Telegram. Messages are editable in Arabic and English, each runs **once per event**, and every run is logged in the inspector. |
| Existing backends without screens (§8.1) | `/purchasing`: reorder suggestions per supplier → **purchase order in one click**, purchase orders with status moves and **line receiving**, suppliers with planned vs actual lead time. |
| One-click analyses (7.6) | Report library: **Slow movers** (money stuck in stock), **Sales forecast** (next 30 days vs available, recency-weighted), plus the existing "running out". |
| True ROAS on delivered orders (7.9) | Report library (finance): ad spend per month vs **delivered** revenue. ROAS on placed vs **true ROAS**, and gross profit after ads. |
| Salla connector (7.7) | Done earlier (doc 07). |

Database:
- `20261121000600_ticket_service_metrics.sql`
- `20261121000700_recipe_runs.sql`

## Bugs fixed on the way
- The "high RTO risk" segment counted a status `'returned'` that doesn't exist, so it was always empty. It now uses `returned_to_sender`, and the test fixture uses the real status.
- The orders board briefly showed a shipped order under "item problem" because of an old, never-closed validation problem. Problem lanes now apply only before an order leaves the warehouse.
  - The root cause, validation problems not closing when an order moves on, is noted for follow-up.

## Not built (and why)
- Inbox UI for WhatsApp / IG / email (🟧): the WhatsApp replies needed for confirmations are wired; a full shared inbox is a separate product surface.
- AI sales bot, natural-language "ask your business", role lenses, gamification, shifts and timesheets: later. The Claude connection is ready for the AI items.
- Multiple Shopify stores, Meta Conversions API, SAP B1, social / ads tools: out of scope for now.

## Verified
- Full API suite on a fresh Postgres 16: **804 pass, 0 fail**. New tests:
  - `fulfillment` (7)
  - `customer-insights` (4)
  - `support` (2)
  - `recipes` (3)
  - library reports including a numeric true-ROAS check
- Web: 100 tests pass. Typecheck and lint are clean.
- Browser (demo):
  - The bottlenecks board shows 2 orders over SLA, each with its next action.
  - The orders board lanes are correct.
  - Support, customer lifecycle, automatic messages and purchasing load without errors.
