# 08 — Operix vs Botopia: what we took and built (2026-11-21)

Source: `compatators/botopia.md`. Botopia is an automation agency, not a system of
record; the useful lessons are product rules: a person approves what matters,
quotes for wholesale, leads routed by written rules, and reports sent to where
managers are. Everything below is built, tested and visible in the dashboard.

## Built

| Botopia lesson (§) | What Operix now has |
|---|---|
| Human-in-the-loop as a primitive (12.1) | **Approvals** (`/approvals`): any module raises a request (summary, amount, payload); owner, manager or finance approves, or rejects with a reason. Nobody approves their own request (owners excepted, so a one-person shop isn't blocked). Each decision is audited and triggers the module's follow-up. First user: quote discounts. |
| B2B quotations (12.2) | **Quotations** (`/quotes`): build from catalogue SKUs (catalogue price or a custom price), discount, validity date. Statuses draft → pending approval → approved → sent → accepted / lost / expired. Excel offer in Arabic or English. Accepting creates the order exactly once (discount spread over lines). A discount over 10% (`quotes.discount_approval_percent`) needs approval. Can start from a lead. |
| What to record from a chat (7) | Leads now record **source, summary, quantity, next step and its date**, editable later. |
| Written routing rules (12.4) | **Returning customer → same rep** while that rep is active; otherwise round-robin. **No reply in N minutes → next rep** (`LEAD_RESPONSE_MINUTES`, default 30); the reassignment count is shown. **"Old customer is back"** flag when the customer bought before. |
| Stalled-work digest (12.4) and reports where managers are (12.5) | **Morning report** (`/reports/morning`): yesterday's orders, confirmations, shipping, refusals and cash collected (Cairo day); what's waiting now; unanswered inquiries, quotes with no reply for 3+ days, returns open 7+ days, and stalled inquiries by holder. Sent at the chosen hour to **Telegram** (new provider), **WhatsApp** and/or **email**, in Arabic or English, with a preview and "send now". |
| Lead funnel metrics (12.5) | Report library: *which sources bring buyers*, *how fast each rep replies and closes*, *stalled inquiries and who holds them*, *how are my quotations doing*. |
| n8n ecosystem (12.6) | Templates `automations/n8n/04–06`: chat → lead (with the recorded fields), overdue problem → Telegram, daily stalled work → Telegram. |

Database: `supabase/migrations/20261121000400_approvals_quotes_leads.sql`
(`approval_requests`, `quotes`, `quote_lines`, new lead columns, RLS).

## Not built (and why)
- Document AI for supplier invoices (12.3): needs a model choice and sample documents; the approval object is ready to take "draft receipt → approve".
- Price lists per customer group (12.2, 🟧): next, as quote price rules.
- Natural-language questions over the data (12.7): the Claude connection is in place; this needs a read-only query design first.
- Voice, booking, partner program, marketing guides: outside the product.

## Verified
- Full API suite on a fresh Postgres 16: 783 tests pass, 0 fail, two runs in a row. New tests:
  - `quotes-approvals` (5)
  - `lead-routing` (4)
  - `digest` (3)
  - 4 new library reports
- This also fixed a cross-test flake: two test files deleted every `@test.invalid` user, including each other's. The helper now deletes only the users each file created.
- Web: 100 tests pass. Typecheck and lint are clean.
- Browser (demo):
  - A quote with a 14% discount went to approval.
  - The owner approved it, and it was sent: 5,990 EGP, valid until 5 Dec.
  - The morning report preview renders in Arabic.
