# Madar: limits, contradictions and unknowns

Labels and method: [MADAR_SYSTEM_OVERVIEW.md](MADAR_SYSTEM_OVERVIEW.md). Date: 2026-12-29.

## Access in this round

| Item | State |
| --- | --- |
| Signed-in session in the Playwright browser | None: `/ar/dashboard` went to `/ar/auth`. No login was tried |
| Signed-in screens | Known only from the earlier study of the same day |
| REA | Tried once, no debugging endpoint to connect to. No REA evidence exists for Madar |
| Mobile at 390 × 844 | Not done |
| Question-and-answer sections | Questions seen; most answers not captured. The earlier study opened them for 15 guides |
| Guides captured but not read for this report | How-to-use, inbox, campaigns, SMS, AI, plans, referrals |
| Not looked at again | Issues guide, support tickets guide |

## Four kinds of knowledge

| Area | Feature exists | Screen seen | Behaviour described | Behaviour seen |
| --- | --- | --- | --- | --- |
| Sharing orders by hand | Yes | Yes, no employees | Yes | No |
| Assignment rules | Yes | Tab only | Yes | No |
| Agent's My Work | Yes, per guide | **No** | Yes | No |
| Retry plan settings | Yes, per guide | **No** | Yes | No |
| Order details and timeline | Yes, per guide | **No** | Briefly | No |
| Cancel reasons list | Yes | Menu only | Little | No |
| Cancel report | Yes | Yes, zeros | Yes | No |
| Held orders | Yes | Yes, empty | Yes | No |
| Handover | Yes | Yes, empty | Yes | No |
| Collections | Yes | Yes, empty | Yes | No |
| Month close | Yes | Yes, empty | Yes | No |
| Automations | Yes | Yes, no runs | Yes | No |

## Contradictions

| # | One source | Another source |
| --- | --- | --- |
| C1 | Warehouse guide: a rejected order leaves the flow "for good", "final" | Orders guide: it can be confirmed again. Call-centre guide: it can be assigned |
| C2 | Call-centre guide: the assignment ends when the employee records **any** result | Same guide: with a retry result, the order stays assigned and locked. The first seems to mean only the final manual contact (Inferred) |
| C3 | Settings guide: changes "apply from now on" | Same guide: changing warehouse or direct mode "affects orders in progress" |
| C4 | Settings guide: webhooks "coming soon" | Same guide: full webhook setup, "when enabled" |
| C5 | Accounts guide: collect in parts | Same guide: net + fee must cover the uncollected amount |
| C6 | Purchases and products guides: stock enters **only** through accepted purchases | Warehouse guide: returns restock |
| C7 | Products guide: damage counted against **you** or the courier | Warehouse guide: against the **customer** or the courier |
| C8 | Warehouse guide: refusing a second active shipment means "nothing is sent twice" | Integrations guide: after a timeout, a duplicate is possible; check by hand |
| C9 | Call-centre guide: cancelling always needs a reason | Orders guide: the team "can" record why. It may be required only for callers |
| C10 | Reports guide: six reports | Screen: also a collections report (MO-22) |
| C11 | Settings guide: customers do not like calls at night | Same guide: retry times run all day with no working hours |
| C12 | Settings guide: nine main tabs | First study: ten tabs |

## Unknown, and it matters for a builder

| # | Question | Why |
| --- | --- | --- |
| 1 | When exactly is the first try of the next day? | Needed to copy the plan; choose our own rule instead |
| 2 | Are tries kept one by one, with time and person? | Staff reports and disputes |
| 3 | Two managers sharing the same orders at once | Risk of double assignment |
| 4 | What happens to locked orders when an employee is deactivated? | Orders could be forgotten |
| 5 | Does a postponed order use up tries, and does it come back to the same person? | The guide only describes the admin's reminder |
| 6 | Does the timeline show edits, notes and calls, or only statuses? | Order page design |
| 7 | The ready-made cancel reasons | List not opened |
| 8 | Who sets *failed delivery* on the order? | Courier messages update the shipment only |
| 9 | Undo of a handover, a return file or a closed month | Recovery |
| 10 | One courier transfer covering many orders, with a difference | No record found |
| 11 | Real error texts, speed, volume, offline scanning | Empty workspace |

## Safe ways to close the gaps

1. Owner signs in inside the Playwright browser; then screens, mobile and order page can be read without saving anything. Items 6 and 7 need this.
2. A live demo by Madar with sample orders answers items 1 to 5 and 8 to 11.

## Stated limits

500 orders in one status sync; 200 held orders in one delete; 90 days of sync detail; 20 requests in a burst per API key and 40 per account; a scheduled transfer is dropped after 60 minutes (`G:orders`, `G:integrations`, `G:settings`, `G:call-center`).
