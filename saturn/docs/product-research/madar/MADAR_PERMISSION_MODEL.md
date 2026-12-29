# Madar: roles and permissions

The permission list was not opened again: this session had no login. The verified list (303 permissions, 54 groups, 3 ready-made roles) is in the [first study](../../reverse-engineering/madar/MADAR_PERMISSION_MODEL.md). Labels: [overview](MADAR_SYSTEM_OVERVIEW.md).

## Who may do what

| Act | Needs | Label | Evidence |
| --- | --- | --- | --- |
| Hand out orders | Admin, or anyone who can assign orders | Documented but not observed | `G:call-center` |
| Receive and open assigned orders | *Confirm order* | Documented; the permission itself is Verified | `G:call-center`, RE |
| Edit prices during a call | *Update orders* | Documented but not observed | `G:call-center` |
| Change retry and assignment settings | *Settings* | Documented but not observed | `G:settings` |
| Take an order back | Not named separately in the guide | Unknown | – |
| Each warehouse tab | Its own permission. Distribution, print, prepare, outgoing are named | Partially verified: 6 tab permissions seen | `G:warehouse`, RE |
| Delete held store orders | *Delete orders* | Documented but not observed | `G:orders` |
| Retry held store orders | *Restore orders* | Documented but not observed | `G:orders` |
| Collect money | *Collect orders*, apart from accounting and safes | Documented but not observed | `G:accounts` |
| Safes, expenses | Safes and accounting are separate | Partially verified | `G:accounts`, RE |
| Cancel report | Its own; order and AI reports use dashboard access, WhatsApp its own | Documented but not observed | `G:reports` |
| Cancel reasons | Pick, manage, review, see figures: separate (7 permissions) | Verified list, effect not tested | RE |
| Undo a sync | Its own, apart from retry | Partially verified | `G:integrations`, RE |
| Cancel waiting address tasks in bulk | Its own | Documented but not observed | `G:automations` |

## Ready-made roles

| Role | Permissions | Label |
| --- | --- | --- |
| user | Everything, though described as a regular user | Verified |
| call center | 12: confirm and edit orders, tags, notes, pick a cancel reason, issues, view some lists | Verified |
| support | 11, support tickets only | Verified |

## How it is enforced

| Rule | Label | Evidence |
| --- | --- | --- |
| The page hides a button, and the server refuses the act | Documented but not observed. Not tested | `G:team` |
| Inactive people cannot sign in and are skipped by assignment | Documented but not observed | `G:team`, `G:call-center` |
| Employee kinds (data entry, warehouse, customer service, own) are a label beside the role | Documented; no effect on access found | `G:team` |
| A caller sees only their own orders | Inferred from the "assigned to you" page | `G:call-center` |
| Team-leader role, limited to one group of callers | Not found: Unknown | – |

## For a builder

Four separate rights cover the call centre: work my orders, hand out and transfer, change the plan, see everyone's results. Physical and money acts stay apart from them. This is a **recommendation**, not something Madar names.
