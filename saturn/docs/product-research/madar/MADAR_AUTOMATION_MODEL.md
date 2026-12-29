# Madar: automation model

Source: `G:automations`, `G:call-center`, `G:settings`, `G:integrations`, 2026-12-29. **Documented but not observed** unless noted: the automation pages were seen (MO-17) but had no runs. The builder was not opened. Labels: [overview](MADAR_SYSTEM_OVERVIEW.md).

## Paths

| Part | Contents |
| --- | --- |
| Triggers (5) | New order; order reaches a chosen status; shipment created (one account or any); shipment status reported; assignment taken away |
| Actions (11) | WhatsApp template; WhatsApp message; change order status; correct address and assign courier (AI); give to courier; send upsell; assign to employee; SMS; wait; create issue; add order to customer |
| Checks (3) | Order field yes/no; order at a status; address complete (AI): valid, not valid, not sure |
| Branches | Success and failure for most steps; up to ten for list choices; "no response" optional |
| States | Draft, active, paused, archived |

## Rules

| Rule | Detail |
| --- | --- |
| Versions | Editing makes a new version. Running ones finish on theirs. Retry can use the same or the latest |
| Retry | Only the failed steps, or with the latest version |
| Pause | Stops new runs; running ones finish |
| Waiting | The run is parked and goes on by itself |
| Protected statuses | Distributed, printed, preparing, ready, shipped, delivered, return preparing, returned, partially returned. Checked **when the step runs**. The order is kept and the run takes *Status Not Updated*, with current status, wanted status and reason |
| People | Staff, warehouse and couriers can still change those statuses |
| Customer replies | Same protection. The owner and the last employee are told to contact the customer. A date of today or earlier is refused |
| Deleted status | The step fails |
| Loops | A path that sets its own trigger status **can repeat endlessly**. The guide only warns |
| Assign step | Uses the call-centre rules. Branches: assigned, waiting for assignment time, not eligible |
| Issue step | Needs at least one named employee |
| Upsell | Checked again on acceptance: time limit, order stage, product active |

*Rejected* and *failed delivery* are not in the protected list, so a path may change them (**Inferred**).

## AI address step

| Setting | Value |
| --- | --- |
| Queue limit | 48 hours by default |
| Time to finish once active | 24 hours |
| Reminders | First after 2 hours by default; up to five times; a reply cancels them |
| Same customer, several orders | One at a time |
| Timeout | Goes to *Address Not Corrected* |

## Background jobs outside paths

| Job | Rule | Evidence |
| --- | --- | --- |
| Assignment rules | On arrival, or after the global delay | `G:call-center` |
| Set-time assignment | Shares held orders, one summary message | `G:call-center` |
| Scheduled transfer | 60 minutes of grace | `G:call-center` |
| Retry lock ends | Order is workable again | `G:call-center` |
| Take back | After set hours | `G:call-center` |
| Postponed reminder | App and email to the admin | `G:orders` |
| Duplicate mark | Same phone and items within set hours | `G:settings` |
| Automatic dispatch | Creates the shipment at a chosen status | `G:settings` |
| Automatic tags | Checked when an order, assignment, shipment or upsell changes; up to 5 conditions | `G:customers` |

Limits on runs, order of two paths on one event, and speed: **Unknown**.
