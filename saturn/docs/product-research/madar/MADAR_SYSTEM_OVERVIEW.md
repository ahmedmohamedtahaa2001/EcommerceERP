# Madar: system overview

Research date: 2026-12-29. Read-only. Nothing in Madar was saved, sent or changed.

## Short answer

- Madar gives every piece of daily work an owner and a next step: who calls, when to call again, who packed, which courier signed, which cash box got the money.
- The call centre is its most complete module on paper, and the best source of ideas for SATURN. Its rules are in [MADAR_WORKFLOW_CATALOG.md](MADAR_WORKFLOW_CATALOG.md), W1.
- **No Madar process has been seen running.** The owner's workspace is empty, and this session had no login. Treat rules below as what Madar says it does.

## Files

| File | For |
| --- | --- |
| [MADAR_MODULE_INVENTORY.md](MADAR_MODULE_INVENTORY.md) | Each module: purpose, screens, actions, filters, status of evidence |
| [MADAR_WORKFLOW_CATALOG.md](MADAR_WORKFLOW_CATALOG.md) | Step-by-step rules, call centre first |
| [MADAR_DOMAIN_MODEL.md](MADAR_DOMAIN_MODEL.md) | Records, states, rules |
| [MADAR_PERMISSION_MODEL.md](MADAR_PERMISSION_MODEL.md) | Roles and access |
| [MADAR_AUTOMATION_MODEL.md](MADAR_AUTOMATION_MODEL.md) | Triggers, actions, guards, background jobs |
| [MADAR_DATA_FLOW_MAP.md](MADAR_DATA_FLOW_MAP.md) | How orders, stock and money move |
| [MADAR_UX_PATTERNS.md](MADAR_UX_PATTERNS.md) | Screen patterns, mobile, languages |
| [MADAR_LIMITATIONS_AND_UNVERIFIED_AREAS.md](MADAR_LIMITATIONS_AND_UNVERIFIED_AREAS.md) | Contradictions, unknowns, what was not done |
| [SATURN_VS_MADAR_CAPABILITY_MATRIX.md](../../product/saturn-v2/SATURN_VS_MADAR_CAPABILITY_MATRIX.md) | What SATURN has, takes, changes or refuses |

## Labels

| Label | Meaning here |
| --- | --- |
| **Verified** | Seen on a signed-in screen in the earlier study. Proves the control exists, not that it works |
| **Partially verified** | The screen was seen; the rule behind it comes from the guide |
| **Documented but not observed** | Only Madar's own guide says so |
| **Inferred** | A conclusion. Could be wrong |
| **Unknown** | No evidence |

## Evidence codes

| Code | Source |
| --- | --- |
| `G:name` | Public guide `https://getmadar.net/en/documents/name`, read signed out on 2026-12-29 |
| `S:nn` | Screenshot `nn` in [screenshots/](screenshots/) |
| `MO-`, `MD-` | Ledger of the earlier teardown, `saturn/docs/research/madar-competitive-analysis/EVIDENCE_LEDGER.md` in the main checkout. Not committed when this was written |
| `RE:file` | The first study on this branch, [docs/reverse-engineering/madar](../../reverse-engineering/madar/MADAR_SYSTEM_DISCOVERY.md) |

## How this round was done

| Step | Result |
| --- | --- |
| Open the dashboard in Playwright | Redirected to the sign-in page. No session, so no login was attempted |
| Read public guides in Playwright (English) | Text of 20 guides captured. Read for this study: call centre, orders, warehouse, settings, accounts, automations, reports, team, purchases, dashboard in full or nearly so; integrations, products, customers in large part |
| Second pass for question-and-answer text | The browser call hung for 30 minutes and returned nothing. Most answers were **not** captured this time |
| REA | One attempt to list browser pages at `127.0.0.1:9222`; no endpoint answered. The Playwright browser is controlled through a pipe and has no debugging port. **REA inspected nothing in Madar** |
| Screenshots | None taken this round. The six here are copies from the earlier teardown, checked by eye for customer details; they show empty lists |

## Numbers

| Fact | Label | Evidence |
| --- | --- | --- |
| 24 top menu entries, about 60 pages | Verified | MO-01 |
| 22 built-in order statuses, plus your own | Verified | RE:MADAR_WORKFLOW_CATALOG, `G:orders` |
| 15 kinds of status can be given to a caller (14 named, plus all your own statuses) | Documented but not observed | `G:call-center` |
| 7 assignment states | Documented but not observed | `G:call-center` |
| 5 triggers, 11 actions, 3 checks in automations | Documented but not observed | `G:automations` |
| 303 permissions in 54 groups | Verified | RE:MADAR_PERMISSION_MODEL |
| Couriers: Bosta, J&T, Turbo, Line Express | Verified | RE:MADAR_SYSTEM_DISCOVERY, `G:integrations` |
