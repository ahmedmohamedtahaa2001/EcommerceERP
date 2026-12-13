# Research Plan: UI Architecture, UI State and Dynamic Interface Control

Central question: **how does an application decide WHAT UI to show, WHEN, WHERE, and to WHOM?**

Owner decisions (2026-12-12):

1. **Research first, then redesign.** Phase A writes this knowledge base and changes no application code. Phase B redesigns the SATURN console using the findings. Each Phase B step needs the owner's approval.
2. **Part 3 is mapped onto SATURN.** There is no separate demo app. Doc 11 explains each layer (auth, authorization, navigation, dynamic UI, interaction, UI state, responsive) using SATURN's real code. Where SATURN falls short, it says what would change. No new libraries are added unless a doc justifies one.
3. **Redesign direction (Phase B):** keep the Flora brand colours (green `#006b3f`, gold `#c5a34d`). Use a softer, calmer light theme: lower-glare background, softer borders, quieter accents, text contrast at WCAG AA or better. Improve density and readability: clear type scale, scannable tables, a compact/comfortable toggle, and better mobile layouts. No dark mode for now.

## 1. Project facts (Batch 0 inspection)

| Area | What SATURN uses | Where |
|---|---|---|
| Framework | React 18.3, TypeScript 5.7, Vite 6 | `apps/web/package.json` |
| Routing | React Router 7 (`createBrowserRouter`, route `lazy` property) | `apps/web/src/app/router.tsx` |
| Server state | TanStack Query 5 | `apps/web/src/app/providers.tsx`, `lib/api/*` |
| Session / auth | Session query `["session"]`, `GET /v1/auth/me` | `lib/auth/store.ts`, `layout/ProtectedRoute.tsx` |
| Permissions in UI | `session.user.permissions` string list; nav items carry `permission` | `layout/nav-model.ts`, `layout/Sidebar.tsx`, `lib/nav-visibility.test.ts` |
| Permissions on server | RBAC per organization, `app_perm_orgs()` in RLS, route permission checks | `packages/domain` (RBAC), `docs/architecture/rbac-schema.md` |
| Design system | "Flora.ds" tokens as CSS variables mirrored in Tailwind 3 | `styles/globals.css`, `tailwind.config.ts`, `components/ui/*` |
| Overlays | Modal, Drawer, ConfirmDialog, Toast, CommandPalette, SyncFab | `components/ui/`, `layout/` |
| UI states | Skeleton, EmptyState, ErrorState, DataTable `QueryState`, OfflineBanner | `components/ui/`, `layout/OfflineBanner.tsx` |
| i18n / RTL | EN + AR, per-page `i18n.ts` | `lib/i18n`, `pages/*/i18n.ts` |
| Not used | Radix, Headless UI, Zustand, Redux, XState, React Hook Form | (covered as research, not adopted by default) |

## 2. Batches

| Batch | Output | Domains (directive Part 2) |
|---|---|---|
| 0 | RESEARCH_PLAN, AGENT_ASSIGNMENTS, PROGRESS, SOURCE_REGISTER, QUALITY_REVIEW | — |
| 1 | 01, 02 | I (composition), A (conditional rendering) |
| 2 | 03 | B (UI states, state machines) and the state side of H |
| 3 | 04, 05 | C (roles/permissions), D (routing/navigation) |
| 4 | 06, 07 | E (overlays), F (forms) |
| 5 | 08, 09 | G (responsive), H (dynamic / server-driven UI, flags) |
| 6 | 10 | J (accessibility), K (performance) |
| 7 | 11, README | Part 3 mapped onto SATURN, technology comparison, learning roadmap |

Phase B (redesign) starts only after Batch 7 passes and the owner approves.

## 3. Topic → document map (every directive item has one owner)

Canonical file names (directive Part 4; use exactly these in links): `01-UI-ARCHITECTURE-FUNDAMENTALS.md`, `02-CONDITIONAL-RENDERING-AND-VISIBILITY.md`, `03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md`, `04-ROLE-BASED-UI-AND-PERMISSIONS.md`, `05-ROUTING-AND-NAVIGATION-ARCHITECTURE.md`, `06-MODALS-DRAWERS-AND-OVERLAY-MANAGEMENT.md`, `07-FORMS-AND-INTERACTION-STATES.md`, `08-RESPONSIVE-AND-ADAPTIVE-UI.md`, `09-DYNAMIC-AND-SERVER-DRIVEN-UI.md`, `10-ACCESSIBILITY-AND-RENDERING-PERFORMANCE.md`, `11-PRODUCTION-UI-ARCHITECTURE.md`, `README.md`.

| Doc | Owns |
|---|---|
| 01 UI Architecture Fundamentals | Atomic Design, feature-based architecture, container/presentational, compound, headless, controlled/uncontrolled components, slots, composition over configuration, hooks, providers, component registries (concept), design systems, shared UI libraries, avoiding giant conditional components. The "what/when/where/who" decision model that later docs reference. |
| 02 Conditional Rendering & Visibility | if/else, ternary, `&&` (and the `0` pitfall), switch/lookup maps, early return, guard clauses, composition, render props, HOCs, hooks, dynamic component selection, config/schema/server-driven (overview only, depth in 09), declarative vs imperative, mount vs hide (`hidden`, `display:none`, `visibility:hidden`, `inert`, `<Activity>` status), portals, keys and state reset. The 7-point analysis for each technique. |
| 03 UI State Management & State Machines | The full state list (idle … forbidden), useState/useReducer/Context/Zustand/RTK/XState, FSM and statecharts, derived state, transitions, sync, persistence, URL state vs server state vs UI state, why booleans fail, multi-step form example (loading/success/failure/retry/cancel). |
| 04 Role-Based UI & Permissions | AuthN vs AuthZ, RBAC, ABAC, permission-/role-/feature-/resource-/org-level checks, multi-tenant UI, the 6-role e-commerce matrix, guards, nav filtering, action visibility vs disabled, unauthorized vs forbidden, "frontend visibility is not authorization" with backend enforcement examples (Fastify route check + RLS). |
| 05 Routing & Navigation | Client vs server routing, nested/layout/protected/public/dynamic/lazy routes, loaders, guards, redirects, 404 and error routes, deep links, breadcrumbs, URL params and search params, navigation state, dynamic menu by user/permission/org/route/config. |
| 06 Modals, Drawers & Overlays | Modal types and lifecycle, nested/stacked modals, drawers and bottom sheets, dropdown/popover/tooltip/context menu/toast/alert/banner/command palette/FAB, portals, overlay manager, z-index scale, focus trap and restore, keyboard, scroll lock, `<dialog>`, `popover` attribute, `inert`, ARIA APG patterns, preventing overlay conflicts. |
| 07 Forms & Interaction States | Controlled/uncontrolled, form and field state, validation (sync/async), conditional, dependent, dynamic and multi-step forms, dirty/touched, disabled vs read-only, reset, unsaved-changes warning (`useBlocker`/`beforeunload`), React Hook Form vs Formik vs native React 19 actions (`useActionState`, `useFormStatus`) and what applies to React 18. |
| 08 Responsive & Adaptive UI | Mobile-first, breakpoints, media vs container queries, flex/grid, adaptive layouts, viewport-based rendering (CSS vs JS, `matchMedia`), mobile vs desktop nav, touch vs pointer (`pointer`/`hover` media), reduced motion, high contrast/`forced-colors`, dark mode and theme switching (as research), density modes, RTL/logical properties. |
| 09 Dynamic & Server-Driven UI | Config-driven components, JSON/schema-driven forms, server-driven UI, CMS layouts, dashboards and widget registries, plugins, feature flags, A/B tests, runtime/remote config; an API response choosing widgets; security, validation (Zod), versioning, maintainability. |
| 10 Accessibility & Rendering Performance | Semantic HTML, ARIA, keyboard, focus, screen readers, live regions, error announcements, contrast, WCAG 2.2; reconciliation, re-renders, colocation, memo/useMemo/useCallback (and React Compiler status), lazy/Suspense/code splitting, virtualization, Context update cost, concurrent rendering (`useTransition`, `useDeferredValue`). |
| 11 Production UI Architecture | Part 3 integrated on SATURN: the 7 layers, each with its responsibilities, SATURN's current code, gaps, and the recommended target. Technology comparison tables. Mermaid overview. Inputs for the Phase B redesign. |
| README | Index, reading order, decision cheat-sheet, learning roadmap. |

## 4. Glossary (all docs use these words the same way)

- **Mounted:** the component is in the React tree and its state exists. **Rendered visible:** mounted, and its DOM is shown. **Hidden:** mounted, but its DOM is not shown (CSS / `hidden`). **Unmounted:** not in the tree, and its state is gone.
- **Server state:** a cached copy of data owned by the server (TanStack Query). **Client/UI state:** state owned by the browser (open/closed, selection, draft). **URL state:** state stored in the path or search params.
- **Authentication (AuthN):** who you are. **Authorization (AuthZ):** what you may do. **UI gating:** what we choose to show. It is never authorization.
- **401 Unauthorized** = not authenticated. **403 Forbidden** = authenticated but not allowed.
- **Permission:** an action string such as `orders:write`. **Role:** a named set of permissions.
- **Overlay:** any UI layered above the page (modal, drawer, popover, toast).

## 5. Document template

Each doc: purpose and links to related docs → mental model (with a Mermaid diagram) → techniques. Every important technique answers the 10 questions from Part 7: what, problem, internals, use, avoid, trade-offs, a11y, perf, interactions, production example. Then comparison table(s) → "In SATURN" section (real file paths and what to improve) → pitfalls → sources (direct links). Code is React 18-compatible TypeScript unless it is labelled React 19.

## 6. Quality gates

A reviewer (a fresh agent, never the author) scores each doc 0–5 on: technical accuracy, completeness, source quality, code correctness, practical applicability, clarity, architecture consistency. **Accepted when every score is ≥ 4 and no critical issue is unresolved.** At most 3 correction cycles, then escalate to the owner. Results go in QUALITY_REVIEW.md.

Critical issues: a wrong API, a deprecated pattern shown as current, a security confusion (UI gating presented as authorization), an invented source or number, code that would not compile or that has a React state bug.
