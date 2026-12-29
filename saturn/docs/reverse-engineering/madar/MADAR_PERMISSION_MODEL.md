# Madar: roles and permissions

Evidence: the empty "add role" form and role previews at `https://getmadar.net/ar/roles` (SCREEN, 2026-12-29; nothing saved), and guide `/en/documents/team` (GUIDE). SATURN's own access review: `docs/security/RBAC_ARCHITECTURE_REVIEW.md`.

## Summary

- **303 permissions in 54 groups** (the groups add up to exactly 303). Most are create, read, edit, delete for one kind of record.
- Three ready-made roles, locked. Businesses add their own roles. One role per employee.
- The useful idea is not the number. It is that **risky or physical acts have their own permission**: each warehouse tab, undoing a sync, reviewing cancel reasons, changing who may use a phone number.

## Ready-made roles (SCREEN)

| Role | Permissions | Contents |
| --- | --- | --- |
| user | All | Described only as "regular user", yet it holds everything. Easy to give by mistake |
| call center | 12 | Orders: confirm, edit, read order settings, tags, internal notes. Products: view. Issues: create, view. Roles and users: view. Pick a cancel reason. View tags |
| support | 11 | Support tickets only |

The page's cards showed 0 roles above this table of 3 (SCREEN).

## The 54 groups, by area

Numbers are how many permissions each holds.

| Area | Groups |
| --- | --- |
| Orders | Orders in two groups (6 and 14); returns 1; collection 2 (translated oddly, INFERRED); cancel reasons 7; sales invoice 4; payments 1 |
| Warehouse and stock | **Warehouse tabs 6**; warehouses and places 8; products 5; categories 4 |
| Couriers and stores | Couriers 4; courier rules 4; stores 5, including **undo a sync**; apps 1 |
| Money | Accounting 2; safes 2; transactions 4, including cancel; purchases 4; purchase returns 4; suppliers 4 |
| Customers and messaging | Customers 4; segments 6; contacts 4; conversations 4; comments 6; WhatsApp 12; Instagram 17; Messenger 18; SMS 12; campaigns 5; upsells 4; tags 4; tag rules 4 |
| Automation and AI | Automations 7; AI agents 4; AI assistant 7 |
| Follow-up | Issues 15; support tickets 13; notifications 2 |
| Team and settings | Users 12; roles 4; permissions 3; settings 2; dashboard 1; getting started 1 |
| Madar's own business | Plans 4; subscriptions 3; wallet 2; add-ons 3; referrals 14; blog 9; assets 4; platform audit 1 |

### The ones worth copying as ideas

| Permission idea | Why | SATURN today |
| --- | --- | --- |
| One for each warehouse step: distribute, print, scan and pack, hand over, receive returns, log | A packer cannot hand parcels over; a returns clerk cannot print labels | `inventory:write` and `shipments:write` cover several steps |
| Confirm orders, apart from edit orders | Agents need the first, not always the second | `orders:write` covers both |
| Assign or hand out orders | A team leader's task | None; nothing to assign yet |
| Undo a sync | Writes many changes back to the store | No undo |
| Choose a cancel reason, manage the list, review typed reasons, see the figures: four levels | Staff use the list; managers shape it | Free text |
| AI may read, or read and change, by area | Limits outside tools | API key scopes; MCP approvals (S-29) |
| Collect money, apart from accounting | The person who counts cash is not the one who closes the month | `finance:write` covers both |

## How access is applied (GUIDE)

| Rule | SATURN |
| --- | --- |
| Checked twice: the screen hides it, the server refuses it | Three layers: screen, API, and row security in the database. Stronger |
| You cannot give a role that holds more than yours, change the owner, or give a phone number you cannot use | Raising your own role is refused (RBAC review, section 1) |
| Inactive people cannot sign in; no shared accounts | Same intent |
| A tab permission shows only the orders at that step | SATURN limits by location and role; not by step |
| Collection totals, cancel figures and reports each have a permission | `reports:read` for all reports |

## Weaknesses seen

| Observation | Label |
| --- | --- |
| Too many boxes: a role is hard to check by eye. Two groups have the same name, "Orders" | SCREEN |
| Items for Madar's own staff (platform referrals, plans, platform audit) are listed in a customer's form; one shows a raw code | SCREEN. Effect not tested |
| Safes have only "view" and "edit", so putting money in, taking it out and moving it cannot be separated | SCREEN |
| No approval step by a second person was found | INFERRED from the list. SATURN has one for refunds and MCP actions |

## Recommendation for SATURN

| Step | What | Why | When |
| --- | --- | --- | --- |
| 1 | Add **no** new permission in this release. Use `inventory:write` for return inspection, as the lifecycle design says | Less risk | Now |
| 2 | When handover, assignment and cash boxes are built, add one permission for each: `orders:assign`, `warehouse:handover`, `cash:write` (names are proposals) | These are the acts to separate | With each feature |
| 3 | Custom roles by **copying** a ready-made role and switching items off | Safer than an empty form with 303 boxes | P2, when the owner needs it |

Step 3 is cheaper than the earlier study thought (R20). The database already stores roles for each business, with an `is_system` mark and a link table (`supabase/migrations/20261119000200_operix_rbac.sql:59-79`). But the API still checks the fixed list in `packages/domain/src/rbac.ts`, so both must follow one source first.

**Confidence:** high for the list, medium for how it is enforced.
