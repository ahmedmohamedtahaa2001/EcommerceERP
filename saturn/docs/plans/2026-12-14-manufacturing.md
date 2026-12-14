# Manufacturing module: specification and build plan

Status: **Phase 1 built** (branch `feature/manufacturing`). Later phases are specified here and built one at a time.
Source: the owner's "Manufacturing Module — Detailed Blueprint & System Architecture" (2026-12-14).

SATURN gets a factory side: the clothes the store sells can now be planned, made and tracked inside SATURN,
from the demand (a customer order, or stock running low) to finished goods on the shelf.

## 1. Decisions

| Topic | Decision |
| --- | --- |
| Production model | Hybrid: make to order (MTO, from a sales order) and make to stock (MTS, replenishment). |
| Tracking level | Operation level (every operation is a job with its own runs). Bundles from Phase 2. No serial number per garment. |
| Workflow | Configurable **routing graph** per product: steps and dependencies (sequential, parallel, merge), not fixed stages. |
| Execution | Three levels: manufacturing order (MO) → operation job → operation run. |
| Snapshots | An MO keeps a frozen copy of the approved BOM and routing at release. Later edits never change a released MO. |
| Versions | BOM and routing have numbered versions: `draft → active → archived`. One active version per product. Only a draft can be edited. |
| Quantities | Pieces are integers. Material quantities are `numeric(14,4)` in the material's own unit; money is integer minor units (piastres). No floating point in stored values. |
| Quantity law | For every job: `input = good + rework + scrap + hold + remaining`. Recording more than the input is refused. |
| Materials | Phase 1: a manufacturing materials list (code, unit, standard cost). Phase 2: material stock lives in SATURN's **existing inventory** (owner decision), marked as raw material and never sent to Shopify. |
| Architecture | A new bounded context `manufacturing` in the modular monolith (no microservices). |
| Shopify | Manufacturing never writes to Shopify. Finished goods enter stock in Phase 5 through the inventory context, where the existing two-way rules apply. |

## 2. Where it lives in SATURN

New bounded context **manufacturing** (`apps/api/src/contexts/manufacturing/`):

| Module | Owns | Phase |
| --- | --- | --- |
| `engineering` | Work centers, operation templates, materials list, BOMs and routings with versions | 1 |
| `planning` | Production demand (MTO/MTS), planning board | 1 |
| `production` | Manufacturing orders, operation jobs, runs, settlements, completion | 1 |
| `materials` | Fabric rolls, dye lots, reservations, issue/return/consume, cutting lays, remnants | 2 |
| `shop-floor` | Bundles, WIP movements, department workspaces | 2–3 |
| `workforce` | Employees, skills, lines, shifts, labour and machine time, downtime, maintenance | 3, 6 |
| `quality` | Inspection templates, inspections, defects, dispositions, rework orders | 4 |
| `subcontracting` | Subcontractors, subcontract orders, dispatch/receipt, vendor custody | 4 |
| `costing` | Standard vs actual cost, WIP value, variance | 6 |

Pure rules live in `packages/domain/src/manufacturing.ts` (state machines, routing graph checks, quantity law, BOM
requirements), unit-tested in `packages/domain/tests/manufacturing.test.ts`.

The context reads catalog products/variants, sales orders and stock balances by SQL (read-only, for names, MTO demand
and the planning board). It writes only its own `mfg_*` tables. Moving stock (materials in Phase 2, finished goods in
Phase 5) will go through the inventory context's services, added to `context-map.ts` when that code exists.

## 3. Phase 1 (built)

### 3.1 Data (migration `20261214000100_manufacturing_core.sql`)

| Table | What |
| --- | --- |
| `mfg_work_centers` | Where work happens: code, name, department, capacity (minutes/day), hourly rate |
| `mfg_operations` | Operation templates: code, name, department, default work center, standard minutes (SAM), execution type (`in_house`/`outsourced`), QC required, instructions |
| `mfg_materials` | Materials list: code, name, category (fabric, trim, thread, label, packaging, chemical, other), unit, standard cost per unit |
| `mfg_boms`, `mfg_bom_lines` | BOM versions per product; lines: material, quantity per piece, waste %, optional variant (e.g. black fabric only for black variants) |
| `mfg_routings`, `mfg_routing_steps`, `mfg_routing_links` | Routing versions per product; steps (operation, work center, execution type, standard minutes, QC gate, optional); links (predecessor → successor) |
| `mfg_demands` | Production demand: number `DM-2026-0001`, source (`sales_order`/`replenishment`/`manual`), order and line, variant, quantity, due date, priority, status |
| `mfg_orders`, `mfg_order_lines` | Manufacturing orders: number `MO-2026-0001`, product, status, priority, planned dates, BOM and routing snapshots; lines per variant with planned and finished quantity |
| `mfg_allocations` | Which demand each MO line serves (many-to-many, with quantity) |
| `mfg_jobs`, `mfg_job_links` | Operation jobs generated from the routing snapshot at release, and their dependencies |
| `mfg_job_runs` | Each actual run of a job: who, when, workstation, input, good, rework, scrap, hold, notes; idempotency key |
| `mfg_job_settlements` | Decisions on rework/hold pieces later (→ good or → scrap); the run history is never edited |
| `mfg_sequences` | Per-organization yearly counters for MO and demand numbers |

Every table has `organization_id`, row-level security in the once-per-statement array form, and composite foreign
keys so a row can't point at another organization's data.

### 3.2 Rules

- **Routing graph**: steps must exist, links must not repeat, the graph must have no cycle and at least one step.
  A step with several predecessors is a merge gate: it receives only what every required predecessor has finished
  (`min` of their good quantities). Optional steps can be skipped; a skipped step passes its input straight through.
- **Activating a version** (BOM or routing) checks it (non-empty, valid graph), archives the previous active version,
  and records who approved it and when. Active and archived versions are read-only; a change is a new version
  (copied from any version).
- **MO lifecycle**: `draft → released → in_progress → completed`, and `draft|released → cancelled`. Release needs an
  active BOM and routing for the product and at least one line; it freezes both into the MO and generates the jobs.
  A released MO with no runs can be cancelled; one with work recorded cannot (Phase 3 adds hold).
- **Job status** is computed, not set by hand: `waiting` (nothing received yet), `ready`, `in_progress` (a run is open),
  `paused`, `completed` (every predecessor complete and every piece received is accounted for), `skipped`, `cancelled`.
- **Runs**: start a run, then finish it with quantities; or record a finished run in one step. The server checks the
  quantity law under a row lock, so two people scanning the same job at once can't book the same pieces twice. A
  repeated request with the same idempotency key returns the first result.
- **Settlements**: rework and hold pieces must be resolved (to good or to scrap) before a job can complete.
- **Completing an MO** needs every non-skipped job completed. The person confirms the finished quantity per variant
  line; the total must equal the good output of the last step(s). Demand allocations are then marked fulfilled.
- **Demand**: an MTO demand can be created from a sales order (one per order line) and can't exceed it; an
  MTS/manual demand names a variant, quantity and due date. Allocation never exceeds the demand's open quantity.
- **Planning board**: per variant, open demand − allocated − finished stock available → suggested quantity to make.

### 3.3 Permissions and roles

| API permission | Database keys | Who |
| --- | --- | --- |
| `manufacturing:read` | `manufacturing:read` | owner, manager, production roles, warehouse supervisor, viewer |
| `manufacturing:write` | `manufacturing:plan` | owner, manager, production manager |
| `manufacturing:approve` | `manufacturing:approve` | owner, manager, production manager |
| `manufacturing:execute` | `manufacturing:execute` | owner, manager, production manager, production supervisor, production operator |

New system roles: **production manager** (plans, approves, runs everything in the factory), **production supervisor**
(runs and records work on the floor, reads plans), **production operator** (records own work on the shop floor screen).

### 3.4 API (`/v1/manufacturing/*`, every route in `packages/contracts/src/openapi.ts`)

Setup: work centers, operations, materials (list, create, update). Engineering: products with BOM/routing status,
BOM and routing versions (create/copy, edit draft, activate, archive). Planning: demands (list, create, from order,
cancel), planning board. Production: MOs (list, create, read, update draft, release, cancel, complete), jobs (list by
department/status for the floor, read), runs (start, finish, record), settlements. Overview KPIs.

### 3.5 Screens (EN/AR, `apps/web/src/pages/manufacturing/`)

- **Factory overview** `/manufacturing`: active MOs, pieces in progress, finished today, open demand, MOs at risk (late).
- **Manufacturing orders** `/manufacturing/orders` and detail: lines, job graph by step, runs, release/cancel/complete.
- **Planning** `/manufacturing/planning`: demand list, new demand (from order or for stock), planning board → MO.
- **Engineering** `/manufacturing/engineering`: per product BOM and routing versions; editor for draft versions.
- **Setup** `/manufacturing/setup`: work centers, operations, materials.
- **Shop floor** `/manufacturing/floor`: tablet-first job queue by department; start, finish with good/rework/scrap/hold.

### 3.6 Acceptance tests (Phase 1)

| Scenario | Expected |
| --- | --- |
| Routing with a cycle | Activation refused |
| Parallel printing + embroidery before sewing | Sewing receives only what both finished |
| Record more pieces than received | Refused (409) |
| Two runs at once on the same job | Total never exceeds input |
| Same request twice (idempotency key) | One run |
| Edit an active BOM | Refused; new version needed; released MO keeps its snapshot |
| Release without active BOM/routing | Refused |
| Complete MO with open rework | Refused until settled |
| MTO demand larger than the order line | Refused |
| Allocate more than demand open quantity | Refused |

## 4. Phase 2a: materials store (built)

Migration `20261215000100_manufacturing_materials.sql`; module `apps/api/src/contexts/manufacturing/materials/`.

- **Materials are inventory items.** Saving a material creates a product of kind `material` with one variant,
  SKU `MAT-<CODE>`, in the same transaction. Stock is kept in whole base units (m → cm, kg → g, liter → ml;
  `stock_factor` 100/1000/1). The unit can't change once there is stock.
- **Never Shopify, enforced in the database:** a material can't be linked to a Shopify product or variant
  (trigger), its stock can't be at a `SHOPIFY-` location (trigger, before the queue trigger, so nothing is
  queued), its kind can't change, and people can't give a store product a `MAT-` SKU. In the app: the product
  push skips `kind = 'material'` (`material-guard.ts`, unit-tested), a Shopify variant whose SKU starts with
  `MAT-` is set aside with the problem `sku-reserved-for-materials`, and the catalog list hides materials.
  Shopify imports are never refused by these rules (an order naming a `MAT-` SKU still comes in).
- **Fabric rolls** (`mfg_fabric_rolls`, ledger `mfg_roll_movements`): one receipt is one roll, with dye lot,
  shade, width, GSM, grade, supplier lot and reference. Hold (balance moves to the `quarantined` stock bucket),
  release, re-measure (difference recorded in the ledger with a reason).
- **Issue and return** (`mfg_material_issues`): to a released or running order, only materials in its frozen
  BOM; from a store location and, for roll materials, a named roll at that location. An issue can't exceed
  available stock (row lock on the balance) or the roll's balance; a return can't exceed what is still out on
  the order or what came from that roll. Each one is one stock movement in the same transaction
  (`StockService.recordInTransaction`). Request keys make repeats record once.
- **Order screen:** per material, needed / issued (and returned) / still to issue / available, with a
  shortage warning; movement history.
- **Permission** `manufacturing:materials` (owner, manager, warehouse supervisor, warehouse staff, production
  manager and supervisor). Warehouse staff also get `manufacturing:read`. Location scope applies as for all stock.

## 4b. Phase 2b: cutting (built)

Migration `20261216000100_manufacturing_cutting.sql`; module `contexts/manufacturing/cutting/`.

- **Markers** (`mfg_markers`): a product's layout on one fabric: ply length (stored in stock units, cm), width,
  efficiency, and the ratio (pieces per variant per ply). Only variants of that product; never a material product.
- **Lays** (`mfg_cutting_lays`): planned for a released or running order from one of its product's markers
  (the fabric must be in the order's frozen BOM). Number `<MO>-L<n>`. The marker's length and ratio are copied,
  so changing the marker later changes no lay. Planned → cut, or planned → cancelled.
- **Cutting** consumes fabric the order *already holds*: per roll, issued − returned − used on earlier cut lays.
  For each roll used: plies × ply length + end bit + remnant ≤ held (`checkRollUse`, unit-tested). The end bit is
  lost; the remnant returns to the store as a **child roll** (`parent_roll_id`, code `<roll>-R<n>`, same lot and
  shade) through a stock movement and a `return` issue row, so the order's net issue and the stock ledger stay
  right. Sending a remnant back needs `manufacturing:materials`; an operator records 0 and the store keeper
  handles it.
- **Bundles** (`mfg_bundles`): made per roll × variant (no shade mixing), split by bundle size
  (`splitBundles`), code `<lay>-NNN`, carrying roll, dye lot and shade. Status `cut` (Phase 3 moves them).
- **Tickets:** printable page per lay with a Code 128 barcode per bundle (own encoder,
  `apps/web/src/lib/barcode/code128.ts`, no new dependency; checked by scanning with the browser's barcode reader).
- **Permissions:** markers and planning a lay: `manufacturing:write`; recording a cut: `manufacturing:execute`.
- **Not done:** a cut doesn't record a run on the routing's cutting step (the supervisor records it as before);
  no automatic plan of how many lays/plies cover an order; no CAD import of markers; no cutting by width/GSM
  reservation; release isn't blocked by a material shortage (`waiting_materials`, still deferred).

## 4c. Phase 3a: bundles on the floor (built)

Migration `20261217000100_manufacturing_floor.sql`; module `contexts/manufacturing/floor/`.

- **Recording a bundle at a step** is one run on that step's job (`ProductionService.recordRunWith`, same
  transaction), so job counts and the "never more than reached a step" rule stay the single truth. Every piece
  must be accounted for (`checkBundleRecord`). Once per bundle per step (unique index).
- **Where a bundle can go** (`bundleNextSteps`): steps not yet passed whose predecessors it has passed or the order
  skipped; parallel steps open together, a merge waits for every branch. Passed = inherited from the parent +
  recorded + settled-to-good.
- **Genealogy:** rework and held pieces split off into child bundles (`<code>-R1`, `-H1`) waiting at that step
  (`origin_job_id`), with the parent's passed steps. Deciding one (`settleWith` with the bundle) sends its good
  pieces on and scraps the rest; the whole child is decided at once. A job-level settlement can't take pieces
  that belong to waiting child bundles (`mfg-settlement-bundled`). A parent whose pieces all split is `split`.
- **Custody:** "take in" at a step records who holds the bundle (`holder_job_id`, `received_by`); optional before
  recording. Events (`mfg_bundle_events`): received, recorded, split, settled.
- **Board:** per step, bundles taken in, coming, parked for a decision, and done.
- **Hold/resume:** `on_hold` with a reason; refuses runs, bundles, cutting and material moves; resume returns to
  the status it was held from. Not allowed while a run is open.
- **Screens:** Scan bundles (works with a keyboard-wedge barcode scanner: code + Enter), WIP board and hold on the
  order page.

## 4d. Phase 3b: people, lines, shifts and downtime (built)

Migration `20261218000100_manufacturing_workforce.sql`; module `contexts/manufacturing/workforce/`.

- **Workers** are floor staff with a badge code and a name (no wages or personal details); a SATURN login is
  optional (`user_id`, must be a member). **Skills**: one level per operation (learning, able, skilled, trainer).
- **Lines** (per department) and the **line a step runs on** (`mfg_jobs.line_id`); a run takes its step's line.
- **Who did a run** (`workerIds` on runs and bundle records): active workers only, each once. A team shares the
  good pieces in whole pieces (`splitOutput`); output per worker reads `mfg_run_workers`. A worker without the
  step's skill is a warning on screen, not a refusal.
- **Shifts** (a shift ending before it starts runs over midnight; `shiftAt`), **daily targets** per line,
  **downtime** (one open stoppage per line or work center; minutes inside the day via `overlapMinutes`) and
  **handover notes**. Days are Cairo days.
- **Screens:** Line board (target vs good, people, downtime, stop/restart, handovers) and People and lines
  (workers, skills, lines, shifts, output).

Not built: wages/piece-rate pay (Phase 5 costing), attendance, automatic downtime from machines.

## 5. Later phases (specified, not built)

**Phase 2b leftovers.** Fabric reservations by dye lot/shade/width/GSM/grade, a lay planner (how many lays and
plies cover the order), CAD marker import, MO release checking material availability (`waiting_materials`).
Depend on answers 1 and 5 in section 6.

**Phase 3 — Execution on the floor** (built: 3a in 4c, 3b in 4d). Originally: bundle genealogy, WIP movements
(`mfg_wip_movements`: from/to operation and location, released by/received by, accepted qty), bundle scan screen,
department workspaces (cutting, sewing line board, washing recipes and batches, printing/embroidery artwork versions,
finishing, packing), production lines, employees and skills matrix, operator assignment with team vs individual output,
shifts and handover, downtime. MO hold/resume.

**Phase 4 — Quality & subcontracting.** Inspection templates and checkpoints (tolerances, evidence, severity),
inspections with sampling, defect master and records, dispositions (rework, repair, hold, scrap, conditional
acceptance), rework orders linked to the original job, FPY/defect/rework/scrap KPIs. Subcontractors (services,
prices, lead time, rating), subcontract orders per outsourced job, dispatches and receipts (partial, missing,
damaged), vendor custody location (goods stay owned, never sellable), incoming QC, reconciliation before close,
vendor performance.

**Phase 5 — Finishing & warehouse.** Packing templates and ratios, cartons and contents, final QC, finished goods
receipt into a location through the inventory context (one movement per receipt, idempotent; at a Shopify location
the existing rules send the stock change only when a person does it), demand fulfilment.

**Phase 6 — Optimisation.** Capacity planning against work center minutes, labour and machine time costing, machine
master and maintenance, standard vs actual cost per variant and variance, WIP valuation (finance owns valuation
rules), production analytics, alerts, AI assistant over the MCP server.

## 6. Questions for the factory (needed before Phase 2b–3 schemas are final)

Also in `docs/product/NEEDS_FROM_YOU.md`.

1. Cutting: do you use CAD/marker software? Is one lay cut for several sizes, or one size per lay?
2. Sewing: is each line fixed to a product, or do people and machines move with the plan?
3. Washing: fixed recipes per product, or decided per batch?
4. Printing/embroidery: before or after sewing (depends on the design)?
5. Materials: are fabrics stored by warehouse/rack/bin today? Which units (meters, kg) do suppliers invoice in?
6. Subcontractors: do they receive raw fabric, cut bundles, or semi-finished pieces?
