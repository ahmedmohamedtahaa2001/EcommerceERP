# Madar: domain model

Business concepts seen in screens and guides. Madar's tables and code are **Unknown**. The full record list and diagram are in the [first study](../../reverse-engineering/madar/MADAR_DOMAIN_MODEL.md). This file adds what was learned about calls, reasons and money. Labels: [overview](MADAR_SYSTEM_OVERVIEW.md).

## Call-centre records

```mermaid
erDiagram
  RULE ||--o{ HELD_ASSIGNMENT : collects
  RULE }o--|{ EMPLOYEE : "shares between"
  ORDER ||--o{ ASSIGNMENT : "one active"
  EMPLOYEE ||--o{ ASSIGNMENT : has
  RETRY_PLAN ||--|{ PLAN_DAY : has
  ASSIGNMENT ||--o{ ATTEMPT : counts
  TRANSFER_SCHEDULE ||--o{ TRANSFER : runs
  TRANSFER ||--|{ ASSIGNMENT : moves
```

| Record | Facts | Label | Evidence |
| --- | --- | --- | --- |
| Assignment rule | Name, description, one condition type, method, employees, priority, hours, days, dates, timezone, optional assignment time, active | Documented but not observed | `G:call-center` |
| Assignment | Order, employee, state (7), tries used, next try, take-back time | Documented; that these sit on one record is Inferred | `G:call-center` |
| Attempt | Counted per day and in total. Whether each try is a separate stored row is Unknown | Inferred | `G:call-center` |
| Retry plan | One per business: uniform or custom days, tries, interval, retry statuses, final status, tell admin | Documented but not observed | `G:settings` |
| Held assignment | Rule, collected at, scheduled for, state | Partially verified (tab) | MO-04 |
| Transfer | From, to, amount, starter, and each person's before, change, after | Documented but not observed | `G:call-center` |

## Other records clarified

| Record | Facts | Label | Evidence |
| --- | --- | --- | --- |
| Cancel reason | From a list or typed; typed ones wait for review; timing before or after shipping is stored | Partially verified | MO-20, S:23, `G:reports` |
| Order note | Internal, with an unread state | Partially verified | MO-06, `G:orders` |
| Status history | Status, time, person | Documented but not observed | `G:orders` |
| Delivery history | A snapshot from Bosta by phone, taken at creation or phone change. Never refreshed by itself | Documented but not observed | `G:orders` |
| Warehouse operation | Action, employee, result, time | Documented but not observed | `G:warehouse` |
| Handover file | One courier, printed or not yet printed | Partially verified | S:12, `G:warehouse` |
| Collection | Net, fee, date, method, safe, courier or none; an order may have several | Partially verified | S:14, `G:accounts` |
| Movement | Balance before and after, person, link to its source, applied/waiting/reversed | Documented but not observed | `G:accounts` |

## Rules that always hold

All **Documented but not observed**.

| # | Rule | Evidence |
| --- | --- | --- |
| 1 | One active employee and one active shipment per order | `G:call-center`, `G:warehouse` |
| 2 | A caller cannot change an order the warehouse has started | `G:call-center` |
| 3 | A transfer keeps the order's status, and its tries if contacted orders are moved | `G:call-center` |
| 4 | One courier per handover or return file; no file on short stock | `G:warehouse` |
| 5 | The first cancel reason is kept when a customer later picks another | `G:automations` |
| 6 | A safe never goes below zero | `G:accounts` |
| 7 | Nothing in a closed period changes status | `G:orders`, `G:accounts` |
| 8 | A shipment keeps its courier account for life | `G:integrations` |

## Two layers worth separating

Madar keeps **the state of the call work** (assignment) apart from **the state of the order**, which is sound. But it also adds follow-up order statuses that change when someone is assigned, so the two layers leak into each other. SATURN should keep only the first idea (**Inferred** judgement).
