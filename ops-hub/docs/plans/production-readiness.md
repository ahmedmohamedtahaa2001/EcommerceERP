# Plan: production readiness (2026-11-13)

Goal: close the missing features, structure and screens from `FEATURES.md` and
`ROADMAP.md` sections 17 and 18, and make the ERP deployable for a real client.
Workers follow `docs/plans/agent-brief.md`.

## Workstreams (run in parallel, each in its own worktree and database)

| ID  | Workstream                                                                                                  | Roadmap items                                   | DB name      | Tenant UUID prefix                  |
| --- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------ | ----------------------------------- |
| WA  | Shopify Admin API: connection, product import, order backfill, reconciliation, integration health           | I-03, I-04, I-05, I-06, I-10                    | `ops_hub_wa` | `00000000-0000-4000-8000-0000000a0` |
| WB  | ERP → n8n events, webhook subscriptions screen, carrier webhook fix                                         | I-11, I-14, M-12a                               | `ops_hub_wb` | `00000000-0000-4000-8000-0000000b0` |
| WC  | AI assistant inside the ERP (business-owned Anthropic key, read-only tools)                                 | M-12b                                           | `ops_hub_wc` | `00000000-0000-4000-8000-0000000c0` |
| WD  | Production hardening: config validation, security headers, CORS, readiness, Docker images, deploy guide, CI | X-01 groundwork, G-01 groundwork                | `ops_hub_wd` | `00000000-0000-4000-8000-0000000d0` |
| WE  | Missing screens and UI gaps                                                                                 | M-03b, M-05b, M-05c, M-06b, M-07b, M-10b, M-11b | `ops_hub_we` | `00000000-0000-4000-8000-0000000e0` |
| WF  | Self-serve signup with email verification and password reset                                                | M-13                                            | `ops_hub_wf` | `00000000-0000-4000-8000-0000000f0` |

Not in scope (needs a human decision first): M-14 performance settings (no
agreed settings to map), I-07 auto-validate Shopify orders, I-12 creating Bosta
deliveries, I-13 COD settlement import, custom roles (M-09b).

## Merge order

WD → WB → WE → WF → WA → WC, each rebased onto the previous result; shared
files (`app.ts`, `wiring.ts`, `openapi.ts`, `router.tsx`, `nav-model.ts`,
i18n index, `problems.ts`) are merged by hand, migrations renumbered in order.
After all merges: full checks, browser verification of every new screen, then
`FEATURES.md`, `ROADMAP.md` and `NEEDS_FROM_YOU.md` updated.

## Ledger

(Updated by the orchestrator as workstreams finish.)
