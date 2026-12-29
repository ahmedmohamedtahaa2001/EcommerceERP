# Madar: interface patterns

Labels: [overview](MADAR_SYSTEM_OVERVIEW.md). The screens were seen empty, at 1440 px, in the earlier study. The longer review is its `MADAR_UX_TEARDOWN.md`.

## Patterns

| Pattern | Where | Label | Evidence | Use for SATURN |
| --- | --- | --- | --- | --- |
| One page shape: title, small cards, tabs, search and tools, table, paging | Nearly every list | Verified | S:03, S:07, S:14 | Already close to SATURN's |
| Info icon with a definition on each card | Most cards | Verified | S:12, S:23 | Take |
| Setup progress always in the top bar | All pages | Verified | S:03 | Consider |
| `⌘K` to jump, `/` to search the table | All pages | Verified | S:03 | Take `/` |
| Filters open inside the page; Apply is needed | Orders, reports | Verified | S:05, S:23 | Neutral |
| One large scan box, with one column per courier below | Outgoing | Verified | S:12 | Take |
| Sound for right and wrong, with a mute button | Scan pages | Button Verified; sound documented | S:12, `G:warehouse` | Take |
| Bulk buttons stay visible but off until rows are ticked | Held orders | Verified | S:07 | Take |
| "Retry all **eligible**", beside "retry selected" | Held orders | Verified | S:07 | Take |
| Preview of before and after for each person | Smart sharing, transfers | Documented but not observed | `G:call-center` | Take |
| Agent opens one next order, not a table | My Work | Documented but not observed | `G:call-center` | Take |
| Tries used, tries left and next time shown before a skip | My Work | Documented but not observed | `G:call-center` | Take |
| Shortfall written beside a disabled button | Collect form | Documented but not observed | `G:accounts` | Take |
| Fix missing data in the same window | Assign courier | Documented but not observed | `G:warehouse` | Take |
| Skipped rows are counted and explained | Bulk status sync, retries | Documented but not observed | `G:orders` | Take |

## Weak points

| Problem | Label | Evidence |
| --- | --- | --- |
| Status cards push the orders table down the page | Verified | S:05 |
| Wide tables scroll sideways inside their box | Verified | S:07 |
| Close pairs of statuses are hard to tell apart | Inferred | `G:orders` |
| Employees list shows load, but no waiting-too-long signal | Verified columns; judgement Inferred | S:03 |

## Mobile (390 × 844)

**Not tested in this study**: no signed-in session. The earlier study saw orders and scan-to-prepare at 500 px without page-wide sideways scroll, and a short check of orders at 390 px (MO-28). Call centre, agent's list, collections and month close on a phone are **Unknown**.

## Arabic and English

| Finding | Label | Evidence |
| --- | --- | --- |
| Arabic right to left; one button switches to English | Verified | S:03 |
| Guides exist in both languages | Verified | `/ar/documents`, `/en/documents` |
| Some English words on Arabic pages | Verified | MO-29 |
| One thing has several names: held orders are "Orders requiring review", "Failed Orders" and "Pending orders" in the English guides, and "طلبات معلقة" on screen | Verified as wording | `G:orders`, `G:integrations`, S:07 |

## Errors and empty screens

Empty lists show a picture and one line (Verified, S:03, S:07, S:14). Real error messages were never seen: **Unknown**.
