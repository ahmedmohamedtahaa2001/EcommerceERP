# 11 · Production UI Architecture (SATURN)

> **Purpose.** This doc brings docs 01–10 together for one real app. The directive's Part 3 asked for a sample multi-role e-commerce admin dashboard. The owner chose to map it onto SATURN instead (RESEARCH_PLAN, decision 2), so each layer below describes SATURN's real code, its gaps, and the target. §4 is the single, ordered backlog for the Phase B redesign.
>
> **Related:**
> - [01 Fundamentals](01-UI-ARCHITECTURE-FUNDAMENTALS.md) (decision model S/D/P/R/V/I/C)
> - [02 Conditional rendering](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md)
> - [03 State](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md)
> - [04 Permissions](04-ROLE-BASED-UI-AND-PERMISSIONS.md)
> - [05 Routing](05-ROUTING-AND-NAVIGATION-ARCHITECTURE.md)
> - [06 Overlays](06-MODALS-DRAWERS-AND-OVERLAY-MANAGEMENT.md)
> - [07 Forms](07-FORMS-AND-INTERACTION-STATES.md)
> - [08 Responsive](08-RESPONSIVE-AND-ADAPTIVE-UI.md)
> - [09 Dynamic UI](09-DYNAMIC-AND-SERVER-DRIVEN-UI.md)
> - [10 Accessibility & performance](10-ACCESSIBILITY-AND-RENDERING-PERFORMANCE.md)
>
> **Status:** written by the orchestrator from the findings in 01–10. It was not reviewed by a separate agent (budget mode, see PROGRESS.md). It describes the code at v1.7 plus the uncommitted 403/order-action changes noted in CHANGELOG "Unreleased".

---

## 1. The whole picture

Every element on a SATURN screen is the answer to seven questions (doc 01 §1):
- **S**tate: what the UI is doing right now;
- **D**ata: what the server says;
- **P**ermission: what this person may do;
- **R**oute: where they are;
- **V**iewport: what device they're on;
- **I**nteraction: what they just did;
- **C**onfig: what this business has turned on.

The layers below each own one or two of these questions.

```mermaid
flowchart TB
  subgraph Server["API (Fastify) — the only real authority"]
    AUTHZ["requirePermission preHandler<br/>+ Postgres RLS (app_perm_orgs)"]
  end
  subgraph Web["Console (React 18 + Vite)"]
    AUTH["1 · Auth layer<br/>session query, ProtectedRoute"]
    PERM["2 · Authorization (UI gating)<br/>permissions[], Guarded, nav filter"]
    NAV["3 · Navigation layer<br/>router.tsx, nav-model, Sidebar, CommandPalette, crumbs"]
    DYN["4 · Dynamic UI layer<br/>dashboard widgets, density pref"]
    INT["5 · Interaction layer<br/>useDialog, Modal, Drawer, ConfirmDialog, Toast"]
    STATE["6 · UI state layer<br/>TanStack Query, DataTable states, ErrorState/EmptyState"]
    RESP["7 · Responsive layer<br/>Tailwind tokens, md: breakpoint, mobile drawer"]
  end
  AUTH --> PERM --> NAV --> DYN
  DYN --> STATE
  INT -.-> STATE
  RESP -.-> NAV
  STATE <-->|"HTTP, 401/403"| AUTHZ
```

**The rule that ties it together:** layers 1–3 decide what to *offer*; only the server decides what is *allowed* (doc 04 §0). Every finding below that hides or disables something is about not offering a broken action, never about security.

---

## 2. The seven layers in SATURN

For each layer: what it does, the files, what works, and the gaps (with the doc that owns the detail).

### 2.1 Authentication layer (who are you)

| | |
|---|---|
| **Responsibility** | Know whether there is a valid session; show a splash while checking; send unauthenticated people to `/login`. |
| **Files** | `lib/auth/store.ts` (`useSession`, `["session"]` query, token in `localStorage`), `layout/ProtectedRoute.tsx`, `pages/auth/LoginPage.tsx`. |
| **Works** | 401 ends the session; v1.7 shows a Retry screen when the server is unreachable instead of a login loop (doc 03 F1). |
| **Gaps** | Login and 401 drop the page the person wanted (doc 05 rank 1). Query cache is not cleared in one place on user switch (doc 04 rec 6). Token storage (`localStorage` vs HttpOnly cookie) is an open security decision (doc 04 rec 11). |

### 2.2 Authorization layer (what may you do: UI gating)

| | |
|---|---|
| **Responsibility** | Hide or disable what the person can't use, and show a clear "not available to you". **The server enforces; the UI only avoids offering dead ends.** |
| **Files** | `session.user.permissions` (string list); `layout/AppShell.tsx` `Guarded` + `nav-model.ts` `requiredPermissionFor`; ~22 inline `permissions.includes(...)` checks in `pages/` (doc 04 count, one grep); `components/ui/ErrorState.tsx` (403 → calm message, uncommitted). Server: `requirePermission` preHandlers, RLS policies with `app_perm_orgs`. |
| **Works** | Nav and route gating; the server guards every write the console offers (checked for order transition, validate and returns: `orders:write`). |
| **Gaps** | No `useCan`/`<Can>` helper (doc 02 R4). Route permission comes from the nav table by longest prefix, so `/orders/new` inherits `orders:read` and pages not in the nav have no client check (doc 05, doc 04 rec 7). Two different "forbidden" components (doc 04 rec 4). No written hide-vs-disable policy (doc 04 rec 5). Approvals nav gated on `orders:read` while deciding needs `approvals:decide` (doc 04 rec 9). |

### 2.3 Navigation layer (where can you go)

| | |
|---|---|
| **Responsibility** | Route table, lazy loading, menu, breadcrumbs, deep links, command palette. |
| **Files** | `app/router.tsx` (route `lazy`, `RouteErrorScreen`), `layout/nav-model.ts`, `Sidebar.tsx`, `CommandPalette.tsx`, `AppShell.tsx` `crumbsFromPath`, `pages/system/NotFoundPage.tsx`. |
| **Works** | 54 lazy route chunks (doc 10 build); permission-filtered menu and palette; v1.7 sidebar and palette accessibility. |
| **Gaps** | No single route registry (path + label + permission + flag) shared by guard, menu, palette and crumbs (doc 05 rank 2). Breadcrumbs come only from nav labels, so detail pages lose their name (rank 3). No pending bar, no `ScrollRestoration`, six pages parse search params by hand (ranks 4, 5, 7). Nested `<main>` in NotFoundPage (rank 8). |

### 2.4 Dynamic UI layer (what is configured)

| | |
|---|---|
| **Responsibility** | Choose sections and widgets from data, permissions and preferences. |
| **Files** | `pages/dashboard/DashboardPage.tsx` (widgets gated by permission), `lib/ui-prefs/density.ts` (v1.7), static `nav-model.ts`. |
| **Works** | Permission-gated dashboard composition in code; density preference on `<html>` so portals follow it. |
| **Gaps / decisions** | No feature-flag system and none needed yet. Doc 09 recommends keeping the dashboard composed in code, and adding a flag reader only when a release needs a kill switch. Type permission names as a union from `packages/domain` (doc 09 rec 4). |

### 2.5 Interaction layer (overlays)

| | |
|---|---|
| **Responsibility** | Modals, drawers, confirmations, toasts, palette: focus in, focus back, Esc, scroll lock, inert background. |
| **Files** | `components/ui/useDialog.ts` (focus, Esc, Tab trap, scroll lock, `inert` on `#root` since v1.7), `Modal.tsx`, `Drawer.tsx`, `ConfirmDialog.tsx`, `Toast.tsx` (portalled since v1.7), `layout/CommandPalette.tsx`. |
| **Works** | One shared dialog hook; form dialogs mount only while open (v1.7); background inert. |
| **Gaps** | No overlay stack, so Esc and Tab wrap conflict when overlays nest (doc 06 §15.9). Dialog uses `aria-label` instead of `aria-labelledby`. ConfirmDialog should be `alertdialog` with focus on Cancel. One `z-50` for everything (no named scale). Mobile sidebar drawer: Esc closes it, but focus is not moved or returned (doc 08 rec 2). |

### 2.6 UI state layer (loading, empty, error, stale, forbidden…)

| | |
|---|---|
| **Responsibility** | Map server state (TanStack Query) and local state onto the 18 UI states of doc 03 §2, consistently. |
| **Files** | `app/providers.tsx` (QueryClient), `components/ui/DataTable.tsx` (`QueryState`), `Skeleton`, `EmptyState`, `ErrorState`, `StaleDataNotice` (v1.7), `layout/OfflineBanner.tsx`, `pages/orders/OrdersTable.tsx`. |
| **Works** | Rows stay on a failed background refresh (v1.7, doc 03 F2); 403 has its own calm state (uncommitted). |
| **Gaps** | Offline-paused and disabled queries fall through to "empty" (doc 03 F3). Boolean clusters for dialogs on the order page (F5, partly fixed). Bulk bar loses which orders failed (F6). No unsaved-changes guard anywhere (doc 07 §15.6). `DataTable` is used by one page while 31 build their own tables (doc 01), so state handling is repeated per page. |

### 2.7 Responsive layer

| | |
|---|---|
| **Responsibility** | One layout from phone to desktop, RTL and LTR, respecting reduced motion, contrast and forced colours. |
| **Files** | `tailwind.config.ts` + `styles/globals.css` (Flora tokens as RGB channels since v1.7), `AppShell.tsx` (`DESKTOP_QUERY` 768px), `Sidebar.tsx` (`md:` classes), `Topbar.tsx`. |
| **Works** | Logical properties for RTL; v1.7 calm palette with AA text greys. |
| **Gaps** | 768px appears separately in JS and CSS (doc 08 rec 1). Reduced-motion covers only the page fade (rec 3). No `forced-colors` rules, and card borders are box-shadow rings that may vanish (rec 4, unverified in a browser). `ink-400` used as text 16 times at 2.02:1, and `ink-300` input borders at 1.44:1 (doc 10 §21.5). |

---

## 3. Technology decisions

SATURN's rule is that a doc must justify any new library. This is the summary across docs 01–10.

| Need | Choice for SATURN | Why / when to revisit |
|---|---|---|
| Server state | **TanStack Query 5** (keep) | Already in place. Doc 03 maps its states. |
| Local UI state | **useState / useReducer** (keep) | Doc 03 §7 recommends a reducer for multi-step flows. XState is not justified yet. |
| Global client store (Zustand/Redux) | **None** | Session lives in the query cache; prefs use `useSyncExternalStore` (density). Revisit only for cross-page client state. |
| Forms | **Native controlled + pure model** (keep `order-draft.ts` style) | React Hook Form is optional for large forms (doc 07 §12). React 19 actions apply only after an upgrade. |
| Headless widgets (Radix etc.) | **Not yet** | Own `useDialog`, Tabs and Modal are adequate. Revisit for combobox, menu and popover (doc 01 open question, doc 06 §14). |
| Route data | **React Router 7 `lazy`** (keep). Loaders are optional | Loaders would enable route-driven crumbs and a pending bar (doc 05). |
| Feature flags | **None until needed** | Doc 09 §7. |
| Validation of API responses | **Not in web yet** | Zod lives in `packages/contracts`. Whether web should depend on it is an open question (doc 09). |
| Virtualization | **No** | Lists are paginated. Revisit with real list sizes (doc 10). |
| React 19 / Compiler | **Not now** | Would unlock `<Activity>`, the `inert` prop and form actions (docs 02, 07, 10). A separate upgrade decision. |

---

## 4. Phase B backlog (ordered)

Each item names its source. "S/M/L" is rough effort. Items marked **decision** need the owner first.

### Step 1: correctness and access (small, high value)

| # | Change | Source | Effort |
|---|---|---|---|
| 1 | Commit the uncommitted 403 state and order-action gating (CHANGELOG "Unreleased") | 03 F4/F5, 04 | done locally |
| 2 | Keep the destination through login and 401 (validated `?next=`) | 05 rank 1 | S |
| 3 | `useCan()` / `<Can>` and one `Forbidden` component; replace inline checks gradually | 02 R4, 04 recs 3–4 | M |
| 4 | Clear the query cache whenever user or org changes | 04 rec 6 | S |
| 5 | Offline-paused and disabled queries show their own state, not "empty" | 03 F3 | S |
| 6 | Enter submits the edit-member form (likely bug: no submit button in the form) | 07 | XS |

### Step 2: interaction and forms

| # | Change | Source | Effort |
|---|---|---|---|
| 7 | Overlay stack: only the top overlay handles Esc and Tab | 06 §11, §15.9 | M |
| 8 | ConfirmDialog → `alertdialog`, focus Cancel; dialogs `aria-labelledby` | 06 §15.9 | S |
| 9 | Mobile drawer focus in/out | 08 rec 2 | S |
| 10 | Unsaved-changes guard on new-order and order edit (**decision:** warn only, or keep the draft across reloads) | 05 rank 6, 07 | S–M |
| 11 | Bulk bar keeps the list of failed orders | 03 F6 | S |

### Step 3: the visual redesign (owner's direction: calm, readable, Flora colours)

| # | Change | Source | Effort |
|---|---|---|---|
| 12 | Semantic token layer (`--color-text`, `-muted`, `-border`, `-surface`, `-focus`…) mapped onto the Flora tokens; migrate components off raw `ink-*` | 01 §5.6 #2 | M |
| 13 | Fix low-contrast uses: informative `ink-400` text → `ink-500`; input borders get a 3:1 token | 10 §21.5 | S |
| 14 | One table component: make `DataTable` (or a successor) serve the 31 hand-built tables, with selection, row activation, density and one tab stop per row | 01 #6, 10 | L |
| 15 | Route registry + route-driven breadcrumbs + pending bar + scroll restoration | 05 ranks 2–4, 7 | M |
| 16 | `forced-colors` and reduced-motion rules; one breakpoint constant | 08 recs 1, 3, 4 | S |
| 17 | `DialogFrame` shared by Modal, Drawer and ConfirmDialog; named z-index scale | 01 #5, 06 | S |
| 18 | Split the 600–900-line pages (ProductDetail, PlatformStore, OrderDetail) | 01 #9 | M each |
| 19 | Component catalogue route: every component in every state, LTR/RTL, both densities, as the visual reference | 01 #11 | M |

### Decisions the owner owes (collected from docs 04–10)

1. Do **Admin** and **Marketing** roles exist, or map onto `manager` / `sales_agent`? (04)
2. Approvals menu: `orders:read` or `approvals:decide`? (04)
3. Should the order draft survive a reload, or just warn before leaving? (07)
4. Should dialogs ask before discarding typed input on Esc/Cancel? (07)
5. Order rows: keep row click, with the order-number link as the only tab stop? (10)
6. Add automated accessibility checks (axe) to tests? (10)
7. React 19 upgrade, and/or a headless component library? (03, 07, 10)

---

## 5. How to work through it

- One step per release (v1.8 = step 1, and so on). Each release gets a CHANGELOG entry, with what was checked and what was not.
- For step 3, build the component catalogue (#19) **first**. It lets the owner see the redesign in both languages and both densities before any page changes.
- Every UI change runs lint, typecheck and web tests. Where possible, check it by eye on the signed-in screens; that needs the local stack (`./start.sh`, Docker).
