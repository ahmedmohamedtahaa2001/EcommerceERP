# 01 — UI Architecture Fundamentals

> Part of the SATURN UI-architecture knowledge base (Phase A: research only, no application code changes).
> Central question: **how does an application decide WHAT UI to show, WHEN, WHERE, and to WHOM?**
> This document sets out the decision model that every later document points back to, then covers the
> component-architecture techniques that make the model workable in code.

## 0. Purpose and related documents

This document owns:

- the **what / when / where / who decision model** (§1), used by every other doc;
- component-architecture techniques (§3): Atomic Design, feature-based folders,
  container/presentational and hooks, custom hooks, compound components, headless components,
  controlled vs uncontrolled components, slots, composition over configuration, providers,
  component registries (concept only), design systems and tokens, shared UI libraries;
- how to avoid giant components full of conditional logic, with a before/after refactor taken from SATURN (§3.14);
- comparison tables (§4), the current state of SATURN with concrete gaps (§5), pitfalls (§6) and sources (§7).

| Related doc | What it takes from this one |
|---|---|
| [02 Conditional Rendering & Visibility](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md) | The *mechanics* of showing/hiding (`&&`, early return, `hidden`, portals, keys). This doc only says *where* the decision should live. |
| [03 UI State Management & State Machines](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md) | The **State** input of the model (§1.2): loading/empty/error, reducers, statecharts. |
| [04 Role-Based UI & Permissions](04-ROLE-BASED-UI-AND-PERMISSIONS.md) | The **Permissions** input. UI gating is never authorization. |
| [05 Routing & Navigation](05-ROUTING-AND-NAVIGATION-ARCHITECTURE.md) | The **Route** input: layouts, guards, URL state. |
| [06 Modals, Drawers & Overlays](06-MODALS-DRAWERS-AND-OVERLAY-MANAGEMENT.md) | Overlay compound components, focus management, z-index scale. |
| [07 Forms & Interaction States](07-FORMS-AND-INTERACTION-STATES.md) | Controlled vs uncontrolled *form fields* in depth. §3.7 here covers the component-API side. |
| [08 Responsive & Adaptive UI](08-RESPONSIVE-AND-ADAPTIVE-UI.md) | The **Viewport** input; density modes; RTL. |
| [09 Dynamic & Server-Driven UI](09-DYNAMIC-AND-SERVER-DRIVEN-UI.md) | The **Config** input; registries in depth (§3.11 here is the concept only). |
| [10 Accessibility & Rendering Performance](10-ACCESSIBILITY-AND-RENDERING-PERFORMANCE.md) | The a11y and perf notes attached to each technique below. |
| [11 Production UI Architecture](11-PRODUCTION-UI-ARCHITECTURE.md) | The seven-layer view of SATURN; reuses the findings of §5. |
| [README](README.md) | Index and reading order. |

Terms follow the glossary in `RESEARCH_PLAN.md` §4: *mounted*, *rendered visible*, *hidden*, *unmounted*;
*server state*, *client/UI state*, *URL state*; *AuthN*, *AuthZ*, *UI gating*; *permission*, *role*; *overlay*.

---

## 1. Mental model: the UI decision model

### 1.1 One sentence

> **Every element on screen is a function of seven inputs: state, data, permissions, route, viewport, interaction and config.**

```text
visible UI = f(State, Data, Permissions, Route, Viewport, Interaction, Config)
```

React's own docs frame rendering the same way: components should be pure, so the same inputs give the same output
(react.dev, *Thinking in React* and *Keeping Components Pure*). The model below just names the inputs an
operations console has, so every "should this show?" question can be traced to **one owner per input**.

### 1.2 The seven inputs

Later docs use the short codes **S, D, P, R, V, I, C**.

| Code | Input | Question it answers | Typical source | Owner in a React app | Example in SATURN |
|---|---|---|---|---|---|
| **S** | State (lifecycle) | *When*: is this loading, empty, errored, stale, saving? | Query status, mutation status, local reducers | TanStack Query status, `useReducer`, state machine | `DataTable` shows skeleton → error → empty → rows from a `QueryState` slice |
| **D** | Data | *What*: which records and which fields exist? | API responses (server state) | TanStack Query cache | Order detail shows `sourceOrderName` only when it differs from `orderNumber` |
| **P** | Permissions | *Who*: may this person see or do it? | Session (`GET /v1/auth/me`) | A session provider plus a `can()` helper | `OrderDetailPage` shows the profit card only with `finance:read`; nav items are filtered by `visibleNavSections` (`layout/nav-model.ts`, used by `Sidebar` and `CommandPalette`) |
| **R** | Route | *Where* in the app is the user? Which entity? | URL path + search params | Router (React Router 7) | `/orders?stage=action&q=…`; `AppShell` checks the route's permission with `requiredPermissionFor` (route-level gate) |
| **V** | Viewport | *Where* physically: size, pointer, motion, direction | CSS media/container queries, `matchMedia`, `dir` | CSS first; a hook only when JS must know | Sidebar is a fixed overlay below `md`, sticky column above |
| **I** | Interaction | *When* (user-driven): open, selected, hovered, focused, dirty | Events | Local `useState`/`useReducer`, close to where it is used | `validateOpen`, `cancelOpen`, row selection `Set` |
| **C** | Config | *What* is switched on for this store/tenant/build? | Feature flags, org settings, env, server-sent layout | Config provider / registry (doc 09) | `nav-model.ts` sections; `platformAdmin` swaps the whole nav |

Two inputs are often confused:

- **D vs S.** Data is the *content* (an order's lines). State is the *lifecycle* of getting or changing it (fetching, failed).
  `orderQuery.data` is D; `orderQuery.isLoading` is S.
- **P vs C.** Permissions vary by *person*; config varies by *tenant, build or experiment*. A feature flag that hides the
  Bosta tab for one store is C; hiding it for a packer is P. Both are UI gating. Neither replaces the server check
  (see [04](04-ROLE-BASED-UI-AND-PERMISSIONS.md)).

### 1.3 Diagram

```mermaid
flowchart LR
  subgraph Inputs
    S["S · State<br/>loading / error / empty / saving"]
    D["D · Data<br/>server state (TanStack Query)"]
    P["P · Permissions<br/>session.user.permissions"]
    R["R · Route<br/>path + search params"]
    V["V · Viewport<br/>size, pointer, motion, dir"]
    I["I · Interaction<br/>open, selected, dirty"]
    C["C · Config<br/>flags, org settings, layout"]
  end

  subgraph Decisions
    WHO{"WHO<br/>may see it?"}
    WHERE{"WHERE<br/>does it go?"}
    WHAT{"WHAT<br/>is shown?"}
    WHEN{"WHEN<br/>which variant now?"}
  end

  P --> WHO
  C --> WHO
  R --> WHERE
  V --> WHERE
  D --> WHAT
  C --> WHAT
  S --> WHEN
  I --> WHEN

  WHO --> OUT["Rendered UI<br/>(mounted & visible / hidden / unmounted)"]
  WHERE --> OUT
  WHAT --> OUT
  WHEN --> OUT

  OUT -. "events" .-> I
  OUT -. "mutations" .-> D
  OUT -. "navigation" .-> R
```

### 1.4 Decision order (resolve from coarse to fine)

Resolve the questions in this order. Each step can end the render early, so later steps never see impossible combinations.

1. **WHO (P, C):** route-level guard first (no session → login; no permission → forbidden screen), then section-level
   (hide a card), then action-level (hide or disable a button). Coarse checks belong in the router and layout; fine checks
   belong next to the element ([04](04-ROLE-BASED-UI-AND-PERMISSIONS.md), [05](05-ROUTING-AND-NAVIGATION-ARCHITECTURE.md)).
2. **WHERE (R, V):** which layout and which slot. Prefer CSS for viewport changes; render different trees only when
   the *behaviour* differs (a drawer on phones, a sidebar on desktop) ([08](08-RESPONSIVE-AND-ADAPTIVE-UI.md)).
3. **WHAT (D, C):** which components and fields. Derive it from data with pure functions; avoid copying data into state.
4. **WHEN (S, I):** which variant right now: skeleton, error, empty, data, saving, dialog open
   ([03](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md)).

### 1.5 Where each decision should live

The architectural rule that follows from the model:

> **Each input is read in one place, turned into a small, named value, and passed down.**
> Leaf components receive *answers* (`canCancel`, `actions[]`, `variant`), not *raw inputs* (`session`, `order`, `window.innerWidth`).

| Decision kind | Put it in | Not in |
|---|---|---|
| "Is the user allowed on this page?" | Route/layout guard | Every page's body |
| "Which actions does this order offer?" | A pure function (`orderActions(order, can)`) with unit tests | Inline `filter(...).map(...)` inside JSX |
| "Loading / error / empty / data?" | One reusable state wrapper (`DataTable`, `QueryBoundary`) | A hand-written ternary chain in each page |
| "Phone or desktop layout?" | CSS (Tailwind breakpoints) | `useWindowSize()` in many components |
| "Is this dialog open?" | Local state in the component that owns the dialog | A global store |
| "Is this feature on for this store?" | Config provider or registry | `if (orgId === "…")` in components |

The rest of this document covers the component techniques that make this rule practical.

---

## 2. The layers of a React UI

A working vocabulary for the rest of the document. Atomic Design (§3.1) is one way to name these; this table is the
more practical cut used across this knowledge base.

```mermaid
flowchart TB
  T["Design tokens<br/>CSS variables: colour, type, space, radius, shadow, z-index, density"]
  PR["UI primitives<br/>Button, Input, Card, Tag, Skeleton"]
  PA["UI patterns<br/>DataTable, Modal, Drawer, Tabs, PageHeader, EmptyState"]
  FE["Feature components<br/>OrdersTable, OrderShippingCard, OrdersFilters"]
  PG["Route pages<br/>OrdersPage, OrderDetailPage"]
  SH["App shell + providers<br/>AppShell, Sidebar, Topbar, QueryClient, I18n, Toast"]
  T --> PR --> PA --> FE --> PG --> SH
```

| Layer | Knows about the domain? | Reads S/D/P/R/V/I/C? | Location in SATURN |
|---|---|---|---|
| Tokens | No | No (values only) | `apps/web/src/styles/globals.css`, `apps/web/tailwind.config.ts` |
| Primitives | No | I only (own focus/hover) | `apps/web/src/components/ui/Button.tsx`, `Input.tsx`, `Card.tsx` |
| Patterns | No (generic types) | S and I passed in as props | `components/ui/DataTable.tsx`, `Modal.tsx`, `Drawer.tsx`, `Tabs.tsx` |
| Feature components | Yes | D via props or own queries; P as booleans | `pages/orders/OrdersTable.tsx`, `OrderShippingCard.tsx` |
| Pages | Yes | R, D, S, P: the composition root of a screen | `pages/orders/OrdersPage.tsx`, `OrderDetailPage.tsx` |
| Shell and providers | Partly (nav) | P, R, V, C | `layout/AppShell.tsx`, `layout/nav-model.ts`, `app/providers.tsx` |

Dependency rule: **imports only point downward.** A primitive never imports a feature; a feature never imports
another feature's *page* file (SATURN breaks this in three places, §5.3).

---

## 3. Techniques

Each important technique answers the ten questions from the directive: **what, problem solved, how it works internally,
when to use, when to avoid, trade-offs, accessibility, performance, interactions with other UI systems, production
version.** Short techniques put the ten answers in a table.

### 3.1 Atomic Design (and its limits)

**What.** A methodology by Brad Frost that names five stages of an interface: atoms, molecules, organisms, templates, pages.
In his words: atoms are "our HTML tags, such as a form label, an input or a button"; "Molecules are groups of atoms bonded
together"; "Organisms are groups of molecules joined together to form a relatively complex, distinct section of an interface";
"Templates consist mostly of groups of organisms stitched together to form pages"; "Pages are specific instances of templates"
(bradfrost.com, *Atomic Web Design*). He describes it as a way to "traverse from abstract to concrete".

**Problem solved.** It gives designers and engineers a shared vocabulary for reuse, and it pushes teams to build a pattern
library instead of one-off pages.

**How it works.** It is a naming and inventory discipline, not a runtime mechanism. Components are sorted by size
and composed upward. *Pages* exist to test the system with real content.

**When to use.** As a mental model when you inventory an existing UI ("which of these 14 card variants are really the
same organism?"), and as a review vocabulary during a redesign.

**When to avoid.** As a folder structure for an application. `atoms/`, `molecules/`, `organisms/` folders force endless
"is this a molecule or an organism?" debates and scatter one feature's files across the tree. Frost himself has said
the labels are not the point and are mainly useful as a mental model (reported in a Qt blog quoting him; the
original quote was not fetched: **(unverified)**).

**Limits.**

| Limit | Why it matters |
|---|---|
| Size is not the right axis for code | What matters for maintenance is *domain knowledge* (does it know about orders?) and *ownership*, not visual size. |
| Atoms rarely matter alone | Frost says atoms are "fairly abstract and often not terribly useful on their own." |
| Templates and pages map poorly to SPAs | In React, layouts are route components (doc 05), and "pages" are data-driven, not static instances. |
| It says nothing about state | The S/I/P inputs of §1 have no place in the five stages. |

**Trade-offs.** Cheap to adopt as vocabulary; costly as a folder structure.
**A11y.** Neutral, but an atom-level inventory is a good place to fix focus rings, labels and contrast once.
**Perf.** Neutral.
**Interactions.** Pairs with design tokens (§3.12) and Storybook-style catalogues (§3.13).
**Production version.** Keep `components/ui` flat (primitives + patterns), organise the app by feature (§3.2), and use
the atomic labels only in design reviews.

### 3.2 Feature-based architecture

**What.** Code is grouped by *business feature* (`orders/`, `inventory/`, `customers/`) instead of by *technical type*
(`components/`, `hooks/`, `services/`). Each feature folder contains its pages, components, hooks, API calls, i18n and tests.
This is the frontend mirror of the bounded contexts SATURN's API already uses (`apps/api/src/contexts/`).

**Problem solved.** In type-based trees, one change touches five distant folders, and nobody can see a feature's public surface.

**How it works.** A convention plus import rules:

```text
src/
  components/ui/          shared design system: no domain imports
  lib/                    cross-cutting: api client, i18n, format, auth
  features/orders/        (SATURN calls this pages/orders/)
    OrdersPage.tsx        route entry
    OrderDetailPage.tsx
    components/           feature-private components
    hooks/                useOrderTransitions.ts
    order-actions.ts      pure domain-for-UI logic + tests
    i18n.ts
    index.ts              public surface for OTHER features
```

Rules that make it work:

1. A feature imports from `components/ui`, `lib`, and other features' **`index.ts` only**.
2. Anything used by two features moves to `lib/` or to a shared component, or is exported deliberately.
3. Enforce with ESLint (`no-restricted-imports` patterns) the same way `apps/api/tests/context-map.test.ts` enforces the API's context map.

| Question | Answer |
|---|---|
| Use when | More than a handful of screens; several people or agents working at once; a domain split already exists (SATURN has one). |
| Avoid when | Tiny apps; early prototypes where feature boundaries are still unknown. |
| Trade-offs | Clear ownership and easy deletion vs. some duplication across features, and the need to decide what is "shared". |
| A11y | Neutral; shared a11y behaviour must still live in `components/ui`. |
| Perf | Helps code splitting: one lazy route chunk per feature falls out naturally (doc 05, doc 10). |
| Interactions | Router (`lazy` per feature), i18n per feature (SATURN already does this), API modules (`lib/api/orders.ts`). |
| Production version | Feature folders with a public `index.ts`, lint-enforced boundaries, shared UI in a separate package or folder with its own tests and catalogue. |

### 3.3 Container / presentational components, and what hooks changed

**What.** The pattern popularised by Dan Abramov (2015): *container* components fetch data and hold state; *presentational*
components receive props and render markup. Abramov later added a note to his original article saying he no longer
recommends splitting components this way, because hooks let you share the logic without the extra component
(the note's existence is confirmed by search results, but the Medium page returned 403 to the fetcher, so the exact
wording is **(unverified)**).

**Problem solved.** Mixing fetching, state and markup in one component made markup impossible to reuse or test without
a server.

**How it works internally.** Before hooks, logic could only be shared through components (HOCs, render props), so the
split was structural. With hooks, the "container" becomes a **custom hook** and the component calls it:

```tsx
// Container-as-hook (React 18)
import { useQuery } from "@tanstack/react-query";
import { getOrder, type OrderDetail } from "../../lib/api/orders";

export function useOrder(id: string) {
  return useQuery({
    queryKey: ["order", id],
    queryFn: () => getOrder(id),
    enabled: id !== "",
  });
}

// Presentational: no fetching, trivially testable and reusable.
export function OrderSummary({ detail }: { detail: OrderDetail }) {
  return <h1 className="text-heading5">{detail.order.orderNumber}</h1>;
}
```

**When the split is still worth it.**

- Generic patterns that must not know about the API (`DataTable` takes a `QueryState` slice instead of a query; SATURN
  does this already, and its doc comment says "Presentation only — the container page owns the query").
- Components shown in a catalogue or visual tests with fake data.
- Components rendered both from live data and from a draft (e.g. an order preview before saving).

**When to avoid.** Splitting every component into two files by reflex. If a component is used once and its logic is three
lines, keep them together; React's docs advise splitting when a component "ends up growing" (react.dev, *Thinking in React*).

| Aspect | Note |
|---|---|
| Trade-offs | Testability and reuse vs. extra props and indirection. |
| A11y | Presentational components are where semantics live; keep ARIA there, not in containers. |
| Perf | Fetching lower in the tree (in the feature component that needs it) avoids re-rendering a whole page when one query updates; TanStack Query de-duplicates identical keys, so colocated queries do not cost extra requests. |
| Interactions | Server state (TanStack Query), Suspense (doc 10), error boundaries. |
| Production version | "Data hooks + mostly presentational components + a thin page that composes them." Generic UI patterns are strictly presentational. |

### 3.4 Reusable custom hooks

**What.** Functions whose names start with `use` that call other hooks. React's docs: "Custom Hooks let you share
*stateful logic* but not *state itself*. Each call to a Hook is completely independent from every other call"
(react.dev, *Reusing Logic with Custom Hooks*).

**Problem solved.** The same effect, subscription or derived value repeated across components.

**Rules from the official docs.**

- Name it `use…` only if it calls hooks; otherwise it is a plain function ("If your function doesn't call any Hooks, avoid the `use` prefix").
- "You don't need to extract a custom Hook for every little duplicated bit of code. Some duplication is fine."
- Avoid "lifecycle" wrapper hooks (`useMount`, `useEffectOnce`, `useUpdateEffect`); name hooks by **purpose** (`useOnlineStatus`, `useChatRoom`).
- Hooks must be pure in their render part, like components.

**SATURN-shaped examples.**

```ts
// lib/auth/use-can.ts: one place that reads the P input.
import { useSession } from "./store";

export function useCan(permission: string): boolean {
  const { session } = useSession();
  return session?.user.permissions?.includes(permission) ?? false;
}
```

```ts
// lib/hooks/use-debounced-value.ts: SATURN currently defines this twice.
import { useEffect, useState } from "react";

export function useDebouncedValue<T>(value: T, ms = 300): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
```

| Aspect | Note |
|---|---|
| When to use | Repeated effect + state pairs; reading a cross-cutting input (P, V, C) so components get answers, not raw sources. |
| When to avoid | Pure computation (write a function); one-off logic; hiding an effect that should not exist (react.dev, *You Might Not Need an Effect*). |
| Trade-offs | Less duplication vs. one more name to learn; a hook that returns 12 values is a hidden giant component. |
| A11y | Behaviour hooks (focus trap, roving tabindex) are the best place to get a11y right once. SATURN's `components/ui/useDialog.ts` is a good example. |
| Perf | Each call is independent; a hook that subscribes to a big context re-renders every caller (doc 10). |
| Interactions | Hooks are the glue between providers (§3.10) and presentational components (§3.3). |
| Production version | A small `lib/hooks/` with tests, named by purpose, typed return values, no lifecycle wrappers. |

### 3.5 Compound components

**What.** A component made of several cooperating parts that share implicit state through context, used like HTML's
`<select>`/`<option>`:

```tsx
<Tabs defaultValue="details">
  <Tabs.List aria-label="Order sections">
    <Tabs.Tab value="details">Details</Tabs.Tab>
    <Tabs.Tab value="shipping">Shipping</Tabs.Tab>
  </Tabs.List>
  <Tabs.Panel value="details">…</Tabs.Panel>
  <Tabs.Panel value="shipping">…</Tabs.Panel>
</Tabs>
```

**Problem solved.** A single component with an `items` array prop cannot easily put a badge in one tab, disable another,
or render panels in a different place. Compound components hand the *structure* to the caller and keep the *behaviour* inside.

**How it works internally.** The root creates a context holding the shared state; each part reads it with `useContext`.
React's docs list context as a preferred alternative to `cloneElement`, which "is uncommon and can lead to fragile code"
(react.dev, *cloneElement*). Older compound components used `React.Children.map` + `cloneElement`; avoid that, because it
breaks as soon as a part is wrapped in another component.

**Full React 18 example (APG-conformant tabs).** It follows the WAI-ARIA Authoring Practices tabs pattern: each `tab`
has `aria-controls` pointing to its panel; each `tabpanel` has `aria-labelledby` pointing to its tab; `aria-selected`
is true on the active tab; Left/Right arrows move between tabs, wrapping at the ends; Home/End are optional; Tab moves
focus out of the list (W3C WAI, *Tabs Pattern*).

```tsx
import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

interface TabsContextValue {
  value: string;
  select: (value: string) => void;
  baseId: string;
}

const TabsContext = createContext<TabsContextValue | null>(null);
/** id of the tab that takes tabIndex=0 when no enabled tab is selected (else null). */
const FallbackTabContext = createContext<string | null>(null);

function useTabsContext(part: string): TabsContextValue {
  const ctx = useContext(TabsContext);
  if (ctx === null) throw new Error(`<Tabs.${part}> must be used inside <Tabs>`);
  return ctx;
}

// Either controlled (value + onValueChange) or uncontrolled with a REQUIRED defaultValue.
type TabsRootProps = {
  onValueChange?: (value: string) => void;
  children: ReactNode;
} & (
  | { value: string; defaultValue?: never }
  | { value?: undefined; defaultValue: string }
);

function TabsRoot({ value, defaultValue, onValueChange, children }: TabsRootProps) {
  const [inner, setInner] = useState(defaultValue ?? "");
  const isControlled = value !== undefined;
  const current = isControlled ? value : inner;
  const baseId = useId();

  const select = useCallback(
    (next: string) => {
      if (!isControlled) setInner(next);
      onValueChange?.(next);
    },
    [isControlled, onValueChange],
  );

  return (
    <TabsContext.Provider value={{ value: current, select, baseId }}>
      {children}
    </TabsContext.Provider>
  );
}

function TabList({ children, "aria-label": ariaLabel }: { children: ReactNode; "aria-label": string }) {
  const { value } = useTabsContext("List");
  const listRef = useRef<HTMLDivElement | null>(null);
  const [fallbackId, setFallbackId] = useState<string | null>(null);

  // Safety net: if `value` matches no enabled tab (a stale URL param, a removed tab),
  // the first enabled tab joins the Tab sequence so the list stays reachable by keyboard.
  // Runs before paint, so there is no visible flash. Re-checked when `value` changes.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list === null) return;
    const hasSelected =
      list.querySelector('[role="tab"][aria-selected="true"]:not([disabled])') !== null;
    const first = list.querySelector<HTMLButtonElement>('[role="tab"]:not([disabled])');
    setFallbackId(hasSelected ? null : (first?.id ?? null));
  }, [value]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const tabs = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([disabled])'),
    );
    const index = tabs.findIndex((tab) => tab === document.activeElement);
    if (index === -1) return;
    // This doc's convention (not an APG rule): in RTL the row is mirrored, so the arrow
    // keys follow the VISUAL direction and ArrowLeft moves to the next tab.
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const step = rtl ? -1 : 1;
    let next: number;
    switch (event.key) {
      case "ArrowRight": next = index + step; break;
      case "ArrowLeft": next = index - step; break;
      case "Home": next = 0; break;
      case "End": next = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    const target = tabs[(next + tabs.length) % tabs.length];
    target?.focus();
    target?.click(); // automatic activation: selection follows focus
  };

  return (
    <FallbackTabContext.Provider value={fallbackId}>
      <div
        ref={listRef}
        role="tablist"
        aria-label={ariaLabel}
        onKeyDown={onKeyDown}
        className="flex gap-1 border-b border-ink-200"
      >
        {children}
      </div>
    </FallbackTabContext.Provider>
  );
}

function Tab({ value, children, disabled }: { value: string; children: ReactNode; disabled?: boolean }) {
  const { value: current, select, baseId } = useTabsContext("Tab");
  const fallbackId = useContext(FallbackTabContext);
  const id = `${baseId}-tab-${value}`;
  const selected = current === value;
  // Roving tabindex: exactly one tab is in the Tab sequence: the selected one,
  // or the fallback when nothing valid is selected. Arrow keys reach the rest.
  const inTabSequence = selected || fallbackId === id;
  return (
    <button
      type="button"
      role="tab"
      id={id}
      aria-controls={`${baseId}-panel-${value}`}
      aria-selected={selected}
      tabIndex={inTabSequence ? 0 : -1}
      disabled={disabled}
      onClick={() => select(value)}
      className={selected ? "border-b-2 border-primary text-primary" : "border-b-2 border-transparent text-ink-600"}
    >
      {children}
    </button>
  );
}

function TabPanel({ value, children, keepMounted = false }: { value: string; children: ReactNode; keepMounted?: boolean }) {
  const { value: current, baseId } = useTabsContext("Panel");
  const selected = current === value;
  if (!selected && !keepMounted) return null; // unmounted: state inside is discarded
  return (
    <div
      role="tabpanel"
      id={`${baseId}-panel-${value}`}
      aria-labelledby={`${baseId}-tab-${value}`}
      hidden={!selected} // hidden: still mounted, state kept (keepMounted)
      tabIndex={0}
    >
      {children}
    </div>
  );
}

export const Tabs = Object.assign(TabsRoot, { List: TabList, Tab, Panel: TabPanel });
```

Notes on the example:

- **Reachability when nothing is selected (both guards are used).** The types make `defaultValue` required for
  uncontrolled use, so the common mistake (`<Tabs>` with no initial tab) fails at compile time. Types cannot catch a
  controlled `value` that matches no tab at runtime (for example `?tab=old` from a bookmarked URL), so `TabList` also
  gives `tabIndex=0` to the first enabled tab whenever no enabled tab is selected. Without that fallback every tab would
  have `tabIndex=-1` and the tab list could not be reached with the Tab key. The check re-runs when `value` changes;
  if tabs are added or removed while `value` stays the same, include that in the effect's dependencies too.
- **RTL arrow keys are this doc's convention, not an APG rule.** The APG text quoted above talks about Left/Right
  Arrow without discussing right-to-left layouts. Making the keys follow the visual direction is a choice made here
  for SATURN's Arabic layout. Test it with Arabic-speaking users before relying on it.
- `value` strings are used inside ids, so they must not contain spaces. `useId` output is unique per root.
- With `keepMounted = false`, an inactive panel is **unmounted** (its state is lost); with `true` it is **hidden**. See
  [02](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md) for when each is right. `aria-controls` then points to an element
  that may not exist; APG does not address this case and many libraries accept it **(unverified)**; using `keepMounted`
  avoids the question.
- The context value object is recreated every render. That is fine here (the root re-renders only on selection); for
  large trees memoise it (§3.10).
- **React 19 only:** `<TabsContext value={…}>` can replace `<TabsContext.Provider value={…}>` (react.dev, *React 19* blog).

| Aspect | Note |
|---|---|
| When to use | Components whose parts users need to arrange: tabs, accordions, menus, selects, dialogs (header/body/footer), data tables with toolbars. |
| When to avoid | Simple, fixed structures (a `Badge`); when parts must never be rearranged (then a closed API is safer). |
| Trade-offs | Flexible markup vs. more API surface; misuse (a `Tab` outside `Tabs`) must fail loudly (the `throw` above). |
| A11y | The root owns ids and keyboard behaviour, so every consumer gets them right. This is the main reason to use the pattern. |
| Perf | One context per instance; every part re-renders when the value changes. Fine for small widgets. |
| Interactions | Controlled/uncontrolled (§3.7), slots (§3.8), headless libraries (§3.6) that ship compound APIs. |
| Production version | Radix Primitives and Headless UI ship compound APIs (`TabGroup`/`TabList`/`Tab`/`TabPanels`/`TabPanel` in Headless UI). |

### 3.6 Headless components

**What.** Components or hooks that provide **behaviour and accessibility without styles**. Radix describes its
Primitives as a "low-level UI component library with a focus on accessibility, customization and developer experience";
they "ship without styles", follow WAI-ARIA patterns "where possible", and are "uncontrolled by default but can also be
controlled" (radix-ui.com, *Introduction*). Headless UI (by the Tailwind team) exposes state to styling through `data-*`
attributes such as `data-selected`, `data-focus`, `data-hover` (headlessui.com, *Tabs*).

**Problem solved.** Accessible widgets (focus trap, roving focus, typeahead, positioning) are hard to build; styled
libraries are hard to rebrand. Headless splits the two.

**How it works internally.** Two shapes:

1. **Headless components** (Radix, Headless UI): compound components (§3.5) rendering minimal DOM, exposing state as
   `data-state="open"` / `data-selected` attributes and accepting `className`. Radix's `asChild` prop "clon[es] the part's
   child and pass[es] it the props and behavior required"; the child must spread props onto its DOM node and, per Radix's
   docs, be wrapped in `React.forwardRef` (radix-ui.com, *Composition*). That requirement is a React 18 detail: in React 19,
   "`forwardRef` is no longer necessary. Pass `ref` as a prop instead" (react.dev, *forwardRef*).
2. **Headless hooks** (e.g. a `useDialog` or `useCombobox`): return state and prop-getters; you render everything.
   SATURN's `components/ui/useDialog.ts` is a headless hook: it moves focus, traps Tab, handles Esc, locks scroll and restores
   focus. `Modal` and `Drawer` are two skins over it.

```tsx
// Styling headless state with Tailwind 3 (SATURN's version): use the arbitrary data variant.
// Tailwind 4 also accepts the shorter `data-selected:` form shown in Headless UI's docs.
<Tab className="text-ink-600 data-[selected]:text-primary data-[selected]:border-primary">Shipping</Tab>
```

| Aspect | Note |
|---|---|
| When to use | Any interactive widget with a WAI-ARIA pattern (menu, listbox, combobox, dialog, tabs, popover, tooltip), when you own the visual design. |
| When to avoid | Static display components; when a fully styled kit already matches your brand and you will never restyle. |
| Trade-offs | Full styling control and tested a11y vs. a dependency, its API churn, and still having to style every state yourself. |
| A11y | The main benefit, but not automatic: you can still break it (an `asChild` child that is not focusable, missing labels). |
| Perf | Small per widget; positioning engines (popovers) add bundle size. |
| Interactions | Tokens (§3.12) style the states; overlays and focus rules in [06](06-MODALS-DRAWERS-AND-OVERLAY-MANAGEMENT.md). |
| Production version | A design-system package that wraps a headless library *once* (`ui/Tabs` built on a primitive) so features never import the library directly. Doc 11 decides whether SATURN adopts one; the plan says no new library without a justification. |

### 3.7 Controlled vs uncontrolled components

**What.** React's docs: a component is "uncontrolled" when it keeps important information in local state the parent cannot
influence; it is "controlled" "when the important information in it is driven by props rather than its own local state."
"Uncontrolled components are easier to use within their parents because they require less configuration. But they're less
flexible when you want to coordinate them together. Controlled components are maximally flexible, but they require the parent
components to fully configure them with props." The terms are not strict: "each component usually has some mix of both"
(react.dev, *Sharing State Between Components*).

**Problem solved.** Deciding *who owns* each piece of state: the "single source of truth" (same page): "for each unique
piece of state, you will choose the component that 'owns' it."

**How it works internally.** Controlled: `value` + `onChange` props; the component renders whatever it is told.
Uncontrolled: `defaultValue` seeds internal `useState`, and later changes to `defaultValue` are ignored. The common
production approach supports both through one hook:

```ts
import { useCallback, useState } from "react";

/** value !== undefined → controlled; otherwise internal state seeded from defaultValue. */
export function useControllableState<T>(options: {
  value?: T;
  defaultValue: T;
  onChange?: (next: T) => void;
}): readonly [T, (next: T) => void] {
  const { value, defaultValue, onChange } = options;
  const [inner, setInner] = useState<T>(defaultValue);
  const isControlled = value !== undefined;
  const current = isControlled ? value : inner;

  const setValue = useCallback(
    (next: T) => {
      if (!isControlled) setInner(next);
      onChange?.(next);
    },
    [isControlled, onChange],
  );

  return [current, setValue] as const;
}
```

Caveat: a component must not switch between controlled and uncontrolled during its life (React warns about this for
native inputs). If `undefined` is a legal value, use a separate flag or `null`.

| Aspect | Note |
|---|---|
| Use controlled when | The parent must react to or constrain the value: URL-synced filters (`OrdersFilters` writes to search params), selection shared with a bulk bar, tabs synced to `?tab=`. |
| Use uncontrolled when | The parent only needs the final value (form submit via `FormData`), or the state is purely local (an accordion nobody else reads). |
| Trade-offs | Controlled: more wiring, more parent re-renders. Uncontrolled: less code, harder to reset or coordinate (reset by changing `key`, see doc 02). |
| A11y | Neutral, but a controlled component that ignores `onChange` looks frozen to keyboard users; always wire both. |
| Perf | Controlled text inputs re-render the owner on each keystroke; keep that owner small (doc 07, doc 10). |
| Interactions | URL state (doc 05) is the "controlled from the router" case; forms in depth in [07](07-FORMS-AND-INTERACTION-STATES.md). |
| Production version | Every design-system widget with state supports both modes (`value`/`defaultValue`/`onValueChange`), as Radix and Headless UI do. SATURN's `Tabs` is controlled-only; its `Modal`/`Drawer` are controlled-only (`open`/`onClose`), which is the right default for dialogs that a page opens. |

### 3.8 Slot patterns

**What.** Named places inside a component where the caller injects content. React has no `<slot>` element; slots are
props whose type is `ReactNode` (or a render function), plus `children` as the default slot.

**Problem solved.** Layout components that should own the *frame* (spacing, borders, responsive behaviour) but not the
*content*. Without slots, the component grows a boolean prop for every variation.

**How it works.** Three forms:

```tsx
import type { ReactNode } from "react";

// 1. Named ReactNode props (SATURN's PageHeader uses title/description/meta/actions this way).
interface PanelProps {
  title: ReactNode;
  actions?: ReactNode;   // top-end slot
  footer?: ReactNode;    // bottom slot
  children: ReactNode;   // default slot
}

export function Panel({ title, actions, footer, children }: PanelProps) {
  return (
    <section className="rounded-lg bg-surface shadow-sm">
      <header className="flex items-start justify-between gap-4 border-b border-ink-200 p-4">
        <h2 className="text-subtitle2 font-bold">{title}</h2>
        {actions !== undefined ? <div className="flex gap-2">{actions}</div> : null}
      </header>
      <div className="p-4">{children}</div>
      {footer !== undefined ? <footer className="border-t border-ink-200 p-4">{footer}</footer> : null}
    </section>
  );
}

// 2. Render-function slot: the component passes data back to the slot.
interface ListProps<T> {
  items: readonly T[];
  renderItem: (item: T, index: number) => ReactNode;
  getKey: (item: T) => string;
}
export function List<T>({ items, renderItem, getKey }: ListProps<T>) {
  return <ul>{items.map((item, i) => <li key={getKey(item)}>{renderItem(item, i)}</li>)}</ul>;
}

// 3. Compound slots: <Panel.Header/>, <Panel.Body/> (see §3.5) when callers need to reorder parts.
```

React's docs recommend "extract components and pass JSX as `children`" before reaching for context, because it removes
the layers that only forward props (react.dev, *Passing Data Deeply with Context*). That is the slot pattern.

| Aspect | Note |
|---|---|
| When to use | Layout frames (page header, card, dialog, drawer, toolbar, empty state with action). |
| When to avoid | When the slot content must be constrained (only `Button`s allowed): use a typed config array instead (§3.9). |
| Trade-offs | Maximum flexibility vs. less consistency: callers can put anything in `actions`. |
| A11y | The frame owns landmarks and headings (`<section>` + `<h2>`); the caller must not add a second heading level by accident. |
| Perf | A `ReactNode` slot is created by the parent, so it re-renders with the parent, not with the frame. Render functions run inside the frame's render. |
| Interactions | Conditional rendering of empty slots (doc 02: check `!== undefined`, not truthiness, so `0` is never printed). |
| Production version | A few frame components with 2–4 named slots each; `children` as the main body; render functions only where data flows back. |

### 3.9 Composition over configuration

**What.** Prefer building variations by **composing** small components over adding **configuration props** to one big one.

```tsx
// Configuration (grows forever):
<Card title="Shipping" showRefresh showEdit editDisabled={!canWrite} footerText="…" variant="compact" collapsible />

// Composition (each part is ordinary JSX):
<Panel
  title={t("orders.shipping.title")}
  actions={canWrite ? <Button size="sm" onClick={onEdit}>{t("action.edit")}</Button> : null}
>
  <ShippingSummary shipment={shipment} />
</Panel>
```

**Problem solved.** The "apropcalypse": every new screen adds a boolean, and the component becomes a giant conditional
block that nobody dares to change.

**How it works.** Small components + slots (§3.8) + compound parts (§3.5) + hooks for shared logic (§3.4).

**When configuration is right.** Configuration wins when the *data* is the product: the nav menu (`layout/nav-model.ts`
is a typed array filtered by permission), table columns (`DataTable`'s `columns` array), status visuals (`StatusPill`'s
lookup map), widget dashboards from a server (doc 09). Rule of thumb:

| If the variation is… | Use |
|---|---|
| A list of similar things that differ only in data (labels, icons, permissions, order) | Configuration (typed array or lookup map) |
| Different structure or behaviour per caller | Composition |
| A small, closed set of visual styles | A `variant` prop with a lookup map (`Button`'s `VARIANT_CLASSES`) |
| On/off of a whole region | The caller renders it or not; no `showX` boolean |

| Aspect | Note |
|---|---|
| Trade-offs | Composition: more JSX at call sites, fewer surprises. Configuration: compact call sites, but the component must know every case. |
| A11y | Composition lets callers pick the right element (`a` vs `button`); configuration must encode it (`href` → link). |
| Perf | Neutral. |
| Interactions | Config-driven and server-driven UI (doc 09) are configuration at app scale, and need the registry of §3.11. |
| Production version | Primitives with a small `variant`/`size` API, frames with slots, typed config for list-shaped UI, no `show*` booleans. |

### 3.10 Provider patterns

**What.** A component at the top of a subtree that puts a value into React context so any descendant can read it without
prop drilling. React's docs list the canonical uses: theming, current account, routing, and managing state with a reducer
(react.dev, *Passing Data Deeply with Context*).

**Problem solved.** Cross-cutting inputs of the decision model: P (session), C (config/flags), locale and direction,
toasts, query client.

**How it works internally.** `createContext(default)` → `<Ctx.Provider value>` → `useContext(Ctx)`. In the docs' words:
"If you pass a different value on the next render, React will update all the components reading it below!" (same page).
Identity matters:
a new object each render re-renders all consumers.

**Production patterns.**

```tsx
import { createContext, useContext, useEffect, useMemo, useReducer, type Dispatch, type ReactNode } from "react";

type Density = "comfortable" | "compact";
interface UiPrefsState { density: Density }
type UiPrefsAction = { type: "setDensity"; density: Density };

// Split state and dispatch: components that only dispatch never re-render on state changes.
const UiPrefsStateContext = createContext<UiPrefsState | null>(null);
const UiPrefsDispatchContext = createContext<Dispatch<UiPrefsAction> | null>(null);

function reducer(state: UiPrefsState, action: UiPrefsAction): UiPrefsState {
  switch (action.type) {
    case "setDensity":
      return { ...state, density: action.density };
  }
}

export function UiPrefsProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, { density: "comfortable" });
  const value = useMemo(() => state, [state]);

  // Put the attribute on <html>, not on a wrapper <div>: Modal, Drawer and Toast portal into
  // document.body, outside any wrapper, and would never see [data-density] CSS variables.
  // Same approach as SATURN's applyDocumentLocale for lang/dir.
  useEffect(() => {
    document.documentElement.dataset.density = state.density;
  }, [state.density]);

  return (
    <UiPrefsStateContext.Provider value={value}>
      <UiPrefsDispatchContext.Provider value={dispatch}>{children}</UiPrefsDispatchContext.Provider>
    </UiPrefsStateContext.Provider>
  );
}

export function useUiPrefs(): UiPrefsState {
  const ctx = useContext(UiPrefsStateContext);
  if (ctx === null) throw new Error("useUiPrefs must be used inside <UiPrefsProvider>");
  return ctx;
}

export function useUiPrefsDispatch(): Dispatch<UiPrefsAction> {
  const ctx = useContext(UiPrefsDispatchContext);
  if (ctx === null) throw new Error("useUiPrefsDispatch must be used inside <UiPrefsProvider>");
  return ctx;
}
```

(`useMemo(() => state, [state])` is shown for clarity; `state` from `useReducer` is already stable between unchanged
renders, so passing `state` directly is equivalent.) **React 19 only:** `<UiPrefsStateContext value={value}>` without `.Provider`.

**Why `document.documentElement` and not a wrapper element.** CSS custom properties inherit through the **DOM** tree, not
the React tree. A portal keeps React context (a portalled `Modal` can still call `useUiPrefs()`), but its DOM node is a
child of `document.body`, so CSS scoped to `[data-density="compact"]` on a wrapper `<div>` inside the app never reaches it.
SATURN's `Modal`, `Drawer` and `Toast` all use `createPortal(…, document.body)`. Setting the attribute on `<html>` makes
the tokens apply to the page and every overlay alike. The effect runs after the first paint, so a stored preference read
on load could flash once; to avoid that, read it before the first render (as `readStoredLocale` does for the locale)
and set the attribute in `main.tsx` or an inline script.

Guidelines:

1. **Try props and `children` first** (react.dev's advice, §3.8). Context is for values many distant components need.
2. **One concern per context.** Session, locale, toasts and UI prefs are separate providers; a single "AppContext" makes
   every consumer re-render on every change.
3. **Throw on a missing provider** instead of a silent default, unless the default is truly usable. (SATURN's
   `ToastContext` defaults to a no-op `showToast`, so a toast fired outside the provider is silently lost.)
4. **Do not put server state in context.** TanStack Query already is the provider for D.
5. **Compose providers in one file** (`app/providers.tsx` in SATURN), ordered by dependency (query client before
   anything that queries).

| Aspect | Note |
|---|---|
| When to use | A value that many distant components read and that changes rarely: session and permissions (P), locale and direction, config and flags (C), UI preferences such as density, the toast API. |
| Trade-offs | No prop drilling and one owner per concern vs. hidden coupling (a component silently depends on a provider above it), harder isolated tests (each test must wrap the provider), and coarse re-renders. |
| When to avoid | Frequently changing values read by many components (pointer position, input text); prefer local state or an external store with selectors (doc 03). |
| A11y | Locale/direction providers must update `<html lang dir>`; SATURN's `applyDocumentLocale` does. |
| Perf | Context has no selectors: all consumers re-render. Split contexts or use `useSyncExternalStore`-based stores (doc 03, doc 10). |
| Interactions | Every input of the decision model that is not local: P, C, locale, V (rarely). |

### 3.11 Component registries (concept)

**What.** A map from a **type key** to a **component**, used to render UI chosen by data or config:

```tsx
import { lazy, Suspense, type ComponentType } from "react";

type WidgetType = "ordersToday" | "codOutstanding" | "lowStock";
interface WidgetProps { title: string }

const WIDGETS: Record<WidgetType, ComponentType<WidgetProps>> = {
  ordersToday: lazy(() => import("./widgets/OrdersToday")),
  codOutstanding: lazy(() => import("./widgets/CodOutstanding")),
  lowStock: lazy(() => import("./widgets/LowStock")),
};

export function Widget({ type, title }: { type: string; title: string }) {
  // Own-property check: a server-sent key such as "constructor" must not resolve to Object.prototype.
  if (!Object.prototype.hasOwnProperty.call(WIDGETS, type)) return null; // unknown type: degrade, never crash
  const Component = WIDGETS[type as WidgetType];
  return (
    <Suspense fallback={<div className="h-32 animate-pulse rounded-lg bg-ink-100" />}>
      <Component title={title} />
    </Suspense>
  );
}
```

(`React.lazy` requires each module to have a **default export** that is a component.)

**Problem solved.** Switch statements that grow with every widget; server-chosen layouts.
**When to use.** Dashboards, server-driven sections, plugin points, status → visual maps (SATURN's `StatusPill` lookup is a
tiny registry of visuals; `nav-model.ts` is a registry of nav items).
**When to avoid.** When the set is small and fixed (a `switch` is clearer), or when typing across the registry gets
harder than the problem.
**Key rules.** Validate the incoming type (Zod), degrade on unknown keys, version the contract, keep registry keys
stable. Security, validation and versioning are covered in [09](09-DYNAMIC-AND-SERVER-DRIVEN-UI.md).

| Aspect | Note |
|---|---|
| How it works internally | A plain object lookup at render time; the component reference found is rendered like any other. With `lazy`, the first render of each key suspends while its chunk loads. |
| Trade-offs | Adding a widget is one line, and the server or config can choose layouts vs. weaker static analysis (an unused registry entry is not flagged), a typed contract to maintain between data and components, and runtime failures when keys drift. |
| A11y | The registry does not help or hurt by itself; each registered component must be accessible alone. Layouts chosen at runtime must still produce a sensible heading order and reading order, and lazy fallbacks should announce loading (`role="status"`) only where that is useful. |
| Perf | Lookups are free. `lazy` per key gives code splitting, but several widgets appearing together cause a burst of chunk requests and several fallbacks; a shared `Suspense` boundary or preloading known keys smooths this (doc 10). Keep the registry object at module level so component identity is stable; a registry rebuilt inside render would remount every widget. |
| Interactions | Config input C (feature flags decide which keys are allowed), permissions P (filter keys before rendering; the server still enforces), error boundaries around each widget, server-driven UI and schema validation (doc 09). |

### 3.12 Design systems and design tokens

**What.** A **design system** is the set of tokens, components, patterns, guidelines and tooling a product's UI is built
from. **Design tokens** are named design decisions (colour, type, space, radius, shadow, motion, z-index) stored as data
and consumed by code. The W3C Design Tokens Community Group published the **Design Tokens Format Module 2025.10**, a
"Final Community Group Report" dated 2025-10-28 that describes a file format to exchange tokens between tools; it is a
community report, **not** a W3C Standard (w3.org community reports page and announcement, via search results; the
specification page itself timed out when fetched, so the `$value`/`$type`/alias syntax details are **(unverified)** here).

**Problem solved.** Rebranding, theming and density changes without editing hundreds of components; consistency across
screens; a single place to meet contrast rules.

**How it works internally: three tiers.**

```mermaid
flowchart LR
  A["Primitive (reference) tokens<br/>--green-700: 0 107 63<br/>--gold-500: 197 163 77<br/>--neutral-900: 26 26 26"]
  B["Semantic (system) tokens<br/>--color-action: var(--green-700)<br/>--color-text: var(--neutral-900)<br/>--color-text-muted<br/>--color-border-subtle<br/>--color-surface-raised"]
  C["Component tokens<br/>--button-primary-bg: var(--color-action)<br/>--table-row-h: var(--density-row-h)"]
  A --> B --> C
  C --> U["Components use semantic or component tokens only"]
```

- **Primitive tokens** say *what the value is* (a green). Components should never use them directly.
- **Semantic tokens** say *what the value is for* (text, muted text, border, focus ring, danger action). A retheme changes
  this mapping, not the components.
- **Component tokens** are optional; they help when one component needs to deviate.

**Tailwind 3 + CSS variables (SATURN's stack).** Tailwind's v3 docs say colour variables must be defined "as just the color
*channels* if you want them to work with the opacity modifier syntax" and "Don't include the color space function or
opacity modifiers won't work" (v3.tailwindcss.com, *Customizing Colors*). That page, as fetched, shows
`rgb(var(--color-primary))` and does not mention the `<alpha-value>` placeholder. The placeholder comes from the
**Tailwind CSS v3.1 release post**: "you can just write a string with an `<alpha-value>` placeholder, and Tailwind will
replace that placeholder with the correct alpha value based on the utility", with the example
`primary: "rgb(var(--color-primary) / <alpha-value>)"` (tailwindcss.com/blog/tailwindcss-v3-1). The pattern below was
also tested for this document with SATURN's own Tailwind (`tailwindcss v3.4.19` from `apps/web/node_modules`) on a
scratch config:

```css
/* globals.css */
:root {
  --flora-ink-900: 26 26 26;           /* channels only, no rgb() and no # */
  --color-text: var(--flora-ink-900);
}
```

```ts
// tailwind.config.ts (excerpt)
colors: {
  ink: { 900: "rgb(var(--flora-ink-900) / <alpha-value>)" },
  text: "rgb(var(--color-text) / <alpha-value>)",
}
```

Output observed: `.bg-ink\/70 { background-color: rgb(var(--c) / 0.7) }` and `.ring-ink\/20 { --tw-ring-color: rgb(var(--c) / 0.2) }`.
With SATURN's form before the 2026-12-12 fix (`"var(--flora-ink-900)"` holding a hex value), the same Tailwind build emitted **no rule at all**
for `bg-ink-900/70` (see §5.4 and its status note).

**Density as tokens.** A compact/comfortable toggle (owner decision 3) is a token switch, not a component rewrite:

```css
:root, [data-density="comfortable"] {
  --control-h: 2.5rem;   /* 40px */
  --row-py: 0.75rem;
  --cell-px: 1rem;
}
[data-density="compact"] {
  --control-h: 2rem;     /* 32px */
  --row-py: 0.375rem;
  --cell-px: 0.75rem;
}
```

```ts
// tailwind.config.ts: expose them as utilities
spacing: { "row-y": "var(--row-py)", "cell-x": "var(--cell-px)" },
height: { control: "var(--control-h)" },
```

Components then use `h-control`, `py-row-y`, `px-cell-x`, and the provider in §3.10 sets `data-density` on
`document.documentElement` (not on a wrapper element, so portalled overlays get the same tokens; see §3.10).
Check target sizes when going compact: WCAG 2.2 SC 2.5.8 *Target Size (Minimum)* is the AA criterion (24 by 24 CSS px,
with exceptions); 44 px is the AAA criterion 2.5.5 (from WCAG 2.2; the WCAG page was not fetched in this session,
**(unverified)** here; doc 10 owns the citation).

| Aspect | Note |
|---|---|
| When to use | Always, as soon as more than one screen exists. |
| When to avoid | Over-tokenising: a token for every one-off margin is noise. Tokenise decisions that repeat or that a theme must change. |
| Trade-offs | Indirection (one more name to look up) vs. safe, global changes. |
| A11y | Contrast is checked once, at the semantic layer (each text token against each surface token it may sit on). Focus-ring colour is a token. Respect `prefers-reduced-motion` and `forced-colors` (doc 08, doc 10). |
| Perf | CSS variables are cheap; changing a variable on `:root` restyles the page without React re-rendering. |
| Interactions | Tailwind config, headless state attributes (§3.6), density provider (§3.10), RTL (logical properties are layout tokens in practice, doc 08). |
| Production version | Primitive → semantic → component tiers in CSS variables (channel form for Tailwind 3); Tailwind config maps only semantic names; a lint rule bans raw palette classes and hex values in components; contrast tests on the token pairs. |

### 3.13 Shared UI libraries (build, adopt, or wrap)

**What.** The code form of the design system: the components every feature imports. Options: build your own
(SATURN today), adopt a styled kit, or **wrap** a headless library inside your own components.

| Option | Pros | Cons | Fits SATURN? |
|---|---|---|---|
| Build everything | Full control, no dependency, small bundle | You own every a11y edge case (see the `Tabs` keyboard bug, §5.4, before the 2026-12-12 fix) | Current state |
| Styled kit (MUI, Mantine, etc.) | Fast, complete | Hard to make look like Flora; heavy theming layer | Poor fit for a brand-led redesign |
| Headless library wrapped in `components/ui` | Tested behaviour, Flora styling, features never import the library | One dependency; you still style every state | Candidate for complex widgets only (menu, combobox, popover); decision belongs to doc 11 |
| Copy-in component recipes (shadcn/ui style) | Code lives in your repo, built on a headless library | You maintain the copies | Same as above |

| Aspect | Note |
|---|---|
| Problem solved | Without one shared library, every feature restyles buttons, tables and dialogs on its own; behaviour (focus, keyboard, loading states) and look drift apart, and a retheme means editing every screen. |
| How it works internally | A folder or package of components with one public entry point; components read tokens (§3.12) and expose a small prop API (`variant`, `size`, slots). When wrapping a headless library, the wrapper is the only file that imports it, so the library can be replaced without touching features. |
| A11y | The library is where a11y is fixed once for everyone: labels, focus rings, keyboard patterns, `aria-*` wiring. A bug there (SATURN's `Tabs`, §5.4, before the 2026-12-12 fix) is also everywhere at once, so it needs keyboard and screen-reader tests of its own. |
| Perf | Barrel files (`index.ts`) are fine with an ES-module bundler that tree-shakes (Vite/Rollup), as long as modules have no side effects on import. Heavy components (charts, rich editors) should stay out of the barrel or be lazy-loaded, so every page does not pay for them (doc 10). |

Practices that matter more than the choice:

1. **One public entry point** (`components/ui/index.ts`; SATURN has this).
2. **A catalogue of every component in every state.** Storybook is the common tool; its docs could not be fetched in this
   session, so the details are not cited here **(unverified)**. A plain "kitchen sink" route rendering every component works too.
3. **Component tests** for behaviour (SATURN has tests for `Button`, `DataTable`, `StatusPill`, `Toast`).
4. **Expose props, not `className` overrides, for variants.** Tailwind's docs: "when you add two classes that target the same
   CSS property, the class that appears later in the stylesheet wins", not the one later in the `class` attribute, and you
   "should just never add two conflicting classes to the same element" (tailwindcss.com, *Styling with utility classes*).
   For component libraries they suggest exposing props for customisation because extra classes "will often conflict".
   SATURN's destructive buttons broke exactly this rule before the 2026-12-12 fix (§5.4).

### 3.14 Avoiding giant components full of conditional logic

**What goes wrong.** A page component reads every input of the decision model itself and mixes all four questions in one
JSX tree: WHO (permission checks), WHAT (which actions exist), WHEN (loading, dialogs open), WHERE (layout). Symptoms:

- 10+ `useState` calls, many of them booleans for dialogs;
- `.filter(...).map(...)` with business rules inside JSX;
- permission strings read in several forms (`session?.user.permissions ?? []`, `?.includes`);
- the same mutation `onSuccess` invalidation list copied;
- untestable: the only way to test "which buttons appear for a pending order" is to render the whole page.

**The technique.** Pull each decision out to the place §1.5 assigns it:

| Step | Move | Into |
|---|---|---|
| 1 | Permission checks | `useCan()` (§3.4) |
| 2 | Business rules for what to show | A **pure function** returning descriptors, unit-tested |
| 3 | Mutations and their invalidations | A **feature hook** (`useOrderTransitions`) |
| 4 | Several "is X open" booleans | **One union state** (`openDialog: "validate" \| "cancel" \| …`), so impossible combinations cannot exist (doc 03) |
| 5 | Repeated markup | A small presentational component (`OrderActionBar`) |
| 6 | Loading/error/empty chains | A reusable state wrapper |

#### Before (condensed from `apps/web/src/pages/orders/OrderDetailPage.tsx`)

```tsx
export function OrderDetailPage() {
  const [validateOpen, setValidateOpen] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [ticketOpen, setTicketOpen] = useState(false);
  const canSeeProfit = (useSession().session?.user.permissions ?? []).includes("finance:read");
  const [cancelNote, setCancelNote] = useState("");
  const [validationResult, setValidationResult] = useState<OrderValidationResult | null>(null);
  // … two queries, two mutations with copied invalidation lists …

  return (
    <PageHeader
      actions={
        detail ? (
          <div className="flex flex-wrap items-center gap-2">
            {detail.canStartReturn ? (
              <Button variant="outlined" onClick={() => setReturnOpen(true)}>{t("returns.startAction")}</Button>
            ) : null}
            {(detail.nextStatuses ?? []).includes("validated") ? (
              <Button onClick={() => { setValidationResult(null); setValidateOpen(true); }}>
                {t("action.validate")}
              </Button>
            ) : null}
            {(detail.nextStatuses ?? [])
              .filter((s) => s !== "validated" && s !== "cancelled" && s !== "label_created")
              .map((status) => (
                <Button key={status} variant="outlined"
                  loading={transitionMutation.isPending && transitionMutation.variables?.to === status}
                  onClick={() => transitionMutation.mutate({ to: status })}>
                  {t(`orders.moveTo.${status}`)}
                </Button>
              ))}
            {(detail.nextStatuses ?? []).includes("cancelled") ? (
              <Button variant="ghost" onClick={() => setCancelOpen(true)}>{t("orders.moveTo.cancelled")}</Button>
            ) : null}
            <Button variant="ghost" onClick={() => setTicketOpen(true)}>{t("cs.openTicket")}</Button>
          </div>
        ) : null
      }
    />
    // … plus four dialogs, each with its own open flag …
  );
}
```

The business rule "`label_created` is never offered as a button, because the shipping panel moves the order there" lives
in a JSX comment inside a `.filter`. Nothing tests it.

#### After

**1. A pure function (WHAT): the rules, testable without React.**

```ts
// pages/orders/order-actions.ts
export type OrderDialog = "validate" | "return" | "cancel" | "ticket";

export type OrderAction =
  | { kind: "dialog"; dialog: OrderDialog; labelKey: string; variant: "primary" | "outlined" | "ghost" }
  | { kind: "transition"; to: string; labelKey: string; variant: "outlined" };

/** Statuses that get their own button or flow, never a plain "move to" button. */
const SPECIAL = new Set(["validated", "cancelled", "label_created"]);

export function orderActions(input: {
  nextStatuses: readonly string[];
  canStartReturn: boolean;
  canWrite: boolean; // UI gating only: the API re-checks orders:write on every transition
}): OrderAction[] {
  const { nextStatuses, canStartReturn, canWrite } = input;
  const actions: OrderAction[] = [];
  if (canWrite && canStartReturn) {
    actions.push({ kind: "dialog", dialog: "return", labelKey: "returns.startAction", variant: "outlined" });
  }
  if (canWrite && nextStatuses.includes("validated")) {
    actions.push({ kind: "dialog", dialog: "validate", labelKey: "action.validate", variant: "primary" });
  }
  if (canWrite) {
    for (const to of nextStatuses) {
      if (!SPECIAL.has(to)) actions.push({ kind: "transition", to, labelKey: `orders.moveTo.${to}`, variant: "outlined" });
    }
  }
  if (canWrite && nextStatuses.includes("cancelled")) {
    actions.push({ kind: "dialog", dialog: "cancel", labelKey: "orders.moveTo.cancelled", variant: "ghost" });
  }
  actions.push({ kind: "dialog", dialog: "ticket", labelKey: "cs.openTicket", variant: "ghost" });
  return actions;
}
```

(Whether `canWrite` should gate these buttons, and whether the server already removes forbidden statuses from
`nextStatuses`, was not checked for this document; the `canWrite` parameter shows *where* such a rule belongs. The
current page does not gate them. See doc 04.)

```ts
// pages/orders/order-actions.test.ts (vitest)
import { describe, expect, it } from "vitest";
import { orderActions } from "./order-actions";

describe("orderActions", () => {
  it("never offers label_created as a plain move", () => {
    const ids = orderActions({ nextStatuses: ["label_created", "picking"], canStartReturn: false, canWrite: true })
      .map((a) => (a.kind === "transition" ? a.to : a.dialog));
    expect(ids).toEqual(["picking", "ticket"]);
  });
});
```

**2. A feature hook: mutations and invalidation in one place.**

```ts
// pages/orders/useOrderTransitions.ts
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { transitionOrder } from "../../lib/api/orders";

export function useOrderTransition(orderId: string, onDone?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { to: string; note?: string }) => transitionOrder(orderId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["order", orderId] });
      void queryClient.invalidateQueries({ queryKey: ["order-events", orderId] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      onDone?.();
    },
  });
}
```

(Toasts stay in the page or move into the hook through `useToast`; either is fine as long as there is one place.)

**3. A presentational component: renders descriptors, knows no rules.**

```tsx
// pages/orders/OrderActionBar.tsx
import { Button } from "../../components/ui";
import { useT } from "../../lib/i18n";
import type { OrderAction, OrderDialog } from "./order-actions";

export function OrderActionBar(props: {
  actions: readonly OrderAction[];
  pendingTo: string | null;
  onOpen: (dialog: OrderDialog) => void;
  onTransition: (to: string) => void;
}) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-center gap-2">
      {props.actions.map((action) =>
        action.kind === "dialog" ? (
          <Button key={action.dialog} variant={action.variant} onClick={() => props.onOpen(action.dialog)}>
            {t(action.labelKey)}
          </Button>
        ) : (
          <Button
            key={action.to}
            variant={action.variant}
            loading={props.pendingTo === action.to}
            onClick={() => props.onTransition(action.to)}
          >
            {t(action.labelKey)}
          </Button>
        ),
      )}
    </div>
  );
}
```

**4. The page: composes answers. One union state instead of four booleans.**

```tsx
export function OrderDetailPage() {
  const { orderId = "" } = useParams<{ orderId: string }>();
  const orderQuery = useOrder(orderId);
  const canWrite = useCan("orders:write");
  const canSeeProfit = useCan("finance:read");
  const [openDialog, setOpenDialog] = useState<OrderDialog | null>(null);
  const close = () => setOpenDialog(null);
  const transition = useOrderTransition(orderId, close);

  const detail = orderQuery.data;
  const actions = detail
    ? orderActions({ nextStatuses: detail.nextStatuses ?? [], canStartReturn: detail.canStartReturn ?? false, canWrite })
    : [];

  return (
    <>
      <PageHeader
        title={detail?.order.orderNumber ?? ""}
        actions={
          <OrderActionBar
            actions={actions}
            pendingTo={transition.isPending ? (transition.variables?.to ?? null) : null}
            onOpen={setOpenDialog}
            onTransition={(to) => transition.mutate({ to })}
          />
        }
      />
      {/* body: loading/error/data via one wrapper; cards unchanged */}
      <CancelOrderDialog open={openDialog === "cancel"} onClose={close} onConfirm={(note) => transition.mutate({ to: "cancelled", ...(note ? { note } : {}) })} />
      {/* … validate / return / ticket dialogs, each `open={openDialog === "…"}` … */}
    </>
  );
}
```

What changed:

| Before | After |
|---|---|
| Rules in JSX, untested | `orderActions` is pure and unit-tested |
| 4 booleans: two dialogs can be "open" at once | One `OrderDialog \| null`: at most one dialog by construction |
| Cancel note state lives in the page | Moves into `CancelOrderDialog` (state colocated with its only user; reset on unmount) |
| Permission strings read inline | `useCan()` |
| Copied invalidation lists | `useOrderTransition` |
| Page ~340 lines | Page mostly composition; each piece small enough to read in one screen |

When **not** to do this: a 60-line page with two conditions. Extraction has a cost; do it when rules repeat, when they
need tests, or when a reader cannot tell at a glance why a button appears.

---

## 4. Comparison tables

### 4.1 Patterns: what each is for

| Pattern | Main question it answers | Owns state? | Owns markup? | Best for | Main risk |
|---|---|---|---|---|---|
| Presentational component | How does it look? | Interaction only | Yes | Display, catalogues, tests | Prop explosion |
| Custom hook | How does it behave / where does data come from? | Yes | No | Shared logic, reading P/C/V | Hooks that return 12 things |
| Compound component | How do parts cooperate? | Shared via context | Parts own their markup | Tabs, menus, dialogs, accordions | Parts used outside root |
| Headless component/hook | How is it accessible? | Yes | Minimal / none | Complex ARIA widgets | Assuming a11y is automatic |
| Slots | Where does caller content go? | No | Frame only | Layout frames | Inconsistent slot content |
| Configuration (typed arrays/maps) | Which items exist? | No | Generated | Nav, columns, status visuals | Growing into a mini-language |
| Provider | Who can read this value? | Yes (one concern) | No | Session, locale, config, toasts | Re-render storms, hidden coupling |
| Registry | Which component for this key? | No | No | Dashboards, server-driven UI | Unvalidated keys, versioning |
| Tokens | What do values mean? | No | No | Theme, density, brand | Primitive tokens used directly |

### 4.2 Controlled vs uncontrolled

| | Controlled | Uncontrolled | Both (`useControllableState`) |
|---|---|---|---|
| Props | `value`, `onChange` | `defaultValue` | all three |
| Source of truth | Parent | Component | Parent if `value` given |
| Reset | Parent sets value | Change `key` | Either |
| Sync to URL / other components | Easy | Hard | Easy when controlled |
| Call-site code | More | Less | Caller chooses |
| SATURN examples | `Tabs`, `Modal`, `Drawer`, `Segmented`, `OrdersFilters` | Native inputs in some forms (not audited) | None yet |

### 4.3 Folder strategies

| Strategy | Example | Good at | Bad at |
|---|---|---|---|
| By type | `components/`, `hooks/`, `services/` | Tiny apps | Finding everything for one feature |
| Atomic | `atoms/`, `molecules/`, `organisms/` | Design inventory | Domain ownership; endless classification debates |
| By feature | `orders/`, `inventory/` + shared `ui/`, `lib/` | Ownership, deletion, code splitting | Needs rules for what is shared |
| By feature + layers inside | `orders/{components,hooks,api}` | Large features | Overkill for small ones |

SATURN uses **by feature** (`pages/<area>/`) with a shared `components/ui` and `lib/`, which is the right base.

### 4.4 Where each decision-model input should be read

| Input | Read in | Passed to leaves as | Anti-pattern |
|---|---|---|---|
| S | The component that owns the query or mutation | `state` slice / `loading` boolean | Re-deriving `isLoading` from `data === undefined` |
| D | Data hooks | Typed props | Copying query data into `useState` |
| P | `useCan()` near the element, or route guard | Booleans (`canEdit`) | Raw permission arrays in leaf components |
| R | Page component / router hooks | Parsed, validated params | Many components calling `useSearchParams` independently |
| V | CSS; a hook only for behaviour changes | Nothing (CSS) or `isDesktop` | `window.innerWidth` in render |
| I | Local state at the lowest common owner | Callbacks | Global store for a dialog flag |
| C | Config provider / registry | Booleans or descriptors | Tenant ids in components |

---

## 5. In SATURN

Everything below was read from the repository on 2026-12-12 (branch `feature/manager-requests-mr`). Line counts come from
`wc -l`. Paths are under `saturn/apps/web/` unless absolute.

### 5.1 Current architecture

| Layer | What exists | Assessment |
|---|---|---|
| Tokens | `src/styles/globals.css` defines `--flora-*` CSS variables (primary/secondary scales, `bg`, `surface`, `ink-100…900`, feedback colours with `-light`/`-dark`). `tailwind.config.ts` maps them as `var(--flora-…)`; type scale (`caption` 12px … `heading3` 32px), radii, shadows, `fade-up` animation and max widths live only in the Tailwind config. | Colour is centralised: good. Tokens are **primitive only** (no semantic layer); type, radius, shadow, spacing and z-index are not CSS variables; there are no density tokens. Before the 2026-12-12 fix, the variable format broke opacity modifiers (§5.4, critical; see the status note there). |
| Primitives and patterns | `src/components/ui/` (33 files, single `index.ts` barrel): `Button`, `IconButton`, `Input`, `Select`, `Checkbox`, `SearchBar`, `Card`, `Badge`, `Tag`, `StatusPill`, `Table`/`THead`/`TH`/`TR`/`TD`, `DataTable`, `Tabs`, `Pagination`, `Modal`, `Drawer`, `ConfirmDialog`, `Toast` (provider + hook), `Skeleton`, `EmptyState`, `ErrorState`, `Avatar`, `Timeline`, `ProgressBar`, `Breadcrumbs` + `PageHeader`, `StatCard`, `Charts`, `useDialog`. | A real, small, dependency-free design system. Good: `variant`/`size` lookup maps in `Button`; `useDialog` as a shared headless hook behind `Modal` and `Drawer`; `StatusPill` never uses colour alone and degrades unknown statuses; `Input` wires `label`, `aria-describedby`, `aria-invalid`; `DataTable` encodes the loading → error → empty → data order. |
| Features | `src/pages/<area>/` (35 areas), each with its own `i18n.ts`. Orders is split well: `OrdersPage` (262 lines) composes `OrdersFilters`, `OrdersTable`, `OrdersBulkBar`; detail composes `OrderDetailsCard`, `OrderShippingCard`, `OrderWarehouseCard`, `OrderProgress`, dialogs; pure helpers with tests (`order-draft.ts`). | Feature-based structure is already right. Some files are too large (§5.2). |
| Shell | `src/layout/`: `AppShell` (sidebar + topbar + breadcrumbs + `Outlet`, permission check per route via `requiredPermissionFor`), `Sidebar`, `Topbar`, `CommandPalette`, `SyncFab`, `OfflineBanner`, `ProtectedRoute`, `nav-model.ts` (402 lines, typed config filtered by `visibleNavSections`). | Config-driven nav is a good registry-style use of configuration; tested in `lib/nav-visibility.test.ts`. |
| Providers | `src/app/providers.tsx`: `QueryClientProvider` (stale 30s, no 4xx retry, load-error announcer) → `I18nContext.Provider` (memoised value, updates `<html lang dir>`) → `ToastProvider`. | Clean composition, one concern each. No config/feature-flag provider, no UI-prefs (density) provider. |

### 5.2 Size and complexity of the largest screens

`wc -l` over `src/pages/*/*.tsx` (top entries) and `useState` counts:

| File | Lines | `useState` calls | Notes |
|---|---|---|---|
| `src/pages/products/ProductDetailPage.tsx` | 912 | 18 | Nine components in one file, including `EditProductModal`, `ImagesCard`, `VariantsPanel`; also exports `TrashIcon` and `PlusIcon`, but no other file imports them; `PlusIcon` is defined separately three times (`ProductDetailPage.tsx:897`, `ProductsPage.tsx:594`, `dashboard/DashboardKpis.tsx:62`) |
| `src/pages/platform/PlatformStorePage.tsx` | 758 | 18 | Eight components in one file (cards + two modals) |
| `src/pages/inventory/LocationsPage.tsx` | 667 | 17 | |
| `src/pages/users/UsersPage.tsx` | 610 | 12 | |
| `src/pages/products/ProductsPage.tsx` | 609 | 12 | Defines its own `useDebounced` and exports `ProductThumb` used by other features |
| `src/pages/orders/NewOrderPage.tsx` | 550 | (not counted) | |
| `src/pages/leads/LeadsPage.tsx` | 304 | 17 | Many booleans in a medium file |
| `src/pages/orders/OrderDetailPage.tsx` | 340 | 6 | The before/after example in §3.14 |

Line count alone is not a defect: `ProductDetailPage` is split into internal components. The problem is that the split
stops at the file boundary, so nothing is reusable or testable alone, and the state in the page body is mostly dialog
booleans (doc 03 covers the union-state fix).

### 5.3 Duplicated patterns and boundary leaks

| Finding | Evidence | Why it matters |
|---|---|---|
| `DataTable` is barely used | `<DataTable` appears in 1 page file (`pages/admin/ApiKeysPage.tsx`); `<Table` primitives in 31; raw `<table` in 9 | The "one table wrapper every list page uses" (its own doc comment and `UI_PLAN.md` §5) is not what pages do. `OrdersTable.tsx` re-implements skeleton, error, empty, zebra and row activation. Table density and states cannot be changed in one place. |
| Loading/error/empty written by hand | `<Skeleton` in 57 page files, `<ErrorState` in 41, `<EmptyState` in 38 | The S-input handling is repeated per page instead of a `QueryBoundary`-style wrapper (doc 03). |
| Permission reads in many shapes | `(useSession().session?.user.permissions ?? []).includes(…)` in pages; `session?.user.permissions?.includes(…) ?? false` in `Topbar`; arrays in `CommandPalette`, `SyncFab`, `lib/work-locks/useWorkLocks.ts`, `lib/realtime/useActivityToasts.ts` | No `useCan()`; P is read raw in leaves. Doc 04 builds on this. |
| Two `useDebounced` copies | `pages/orders/OrdersPage.tsx:255`, `pages/products/ProductsPage.tsx:396` | Small, but it signals there is no `lib/hooks/`. |
| Cross-feature imports of page files | `pages/orders/OrderDetailPage.tsx` imports `NewTicket` from `../support/SupportPage`; `pages/dashboard/SalesOverview.tsx` and `pages/analytics/ProductPerformanceSection.tsx` import `ProductThumb` from `../products/ProductsPage` | Breaks the downward-imports rule (§2); loading the order page pulls in the support page module (and its lazy chunk boundary, unverified effect on bundles; doc 10). Move shared pieces to an exported component file or `components/`. |
| `Modal` and `Drawer` duplicate their frame | Both files repeat the scrim, header, close `IconButton` and the same inline close-icon SVG; only the panel position differs | A shared `DialogFrame` (slots: title, body, footer) would remove the copy and give one place for the redesign. |
| Inline SVG icons scattered | `<svg` in 11 `components/ui` files and 21 times across `pages/`; a separate set in `layout/icons.tsx` (314 lines) | No single icon set; stroke widths and sizes can drift during the redesign. |
| Doc drift | `UI_PLAN.md` §2 and `layout/AppShell.tsx` comment say background `#FAFAF8`; `globals.css` sets `--flora-bg: #f6f7f5` | The written contract and the code disagree; the redesign should treat the CSS as the truth and update the plan. |

### 5.4 Defects found while reading the design system

These were confirmed by building the CSS with SATURN's own Tailwind (`node_modules/.bin/tailwindcss -c tailwind.config.ts
-i src/styles/globals.css`, v3.4.19) and by searching the shipped build `dist/assets/index-TmfI5mR5.css` (built Dec 9).
They were **not** checked in a browser.

> **Status:** the owner approved fixing defects 1–3 in app code, and the fix was **applied 2026-12-12 (uncommitted)**;
> §5.4 describes the code before the fix. The shipped fix differs from this document's proposals:
> - **Colours:** it adds new `--flora-*-rgb` channel variables and keeps `--flora-*` as `rgb(var(...))` aliases, instead
>   of turning the existing variables themselves into channels (§3.12).
> - **Button:** it gains `danger`, `danger-outlined` and `danger-text` variants.
> - **Tabs:** it keeps the `items` API and stays controlled-only. It adds Arrow/Home/End keys, `aria-controls` /
>   `aria-labelledby` and an optional `label`. It is **not** the compound version of §3.5.

1. **Critical: opacity modifiers on Flora colours produce no CSS.**
   Colours are configured as `"var(--flora-…)"` with hex values. Tailwind 3 cannot apply `/NN` to such a colour, and
   in the generated CSS there is no rule for `bg-ink-900/70`, `ring-primary/20`, `bg-info-light/50`, `bg-surface/85`
   and similar (the CLI build and the shipped `dist` CSS both lack them; only non-token ones such as `text-white/70` exist).
   A search of `src/` finds **42 distinct token-with-opacity classes used 107 times**, for example:
   - `components/ui/Modal.tsx` and `Drawer.tsx` scrim `bg-ink-900/70`: the backdrop is not dimmed;
   - `components/ui/StatusPill.tsx` tones such as `bg-info-light/50`, `ring-info/25`: these pills get text colour but
     no tinted background or ring colour;
   - `components/ui/Input.tsx` / `Select.tsx` `focus:ring-primary/15`: `focus:ring-4` still applies, so the ring uses
     Tailwind's default ring colour, which the generated CSS sets to `rgb(59 130 246 / 0.5)` (blue), not Flora green;
   - `pages/orders/OrdersTable.tsx` zebra `odd:bg-ink-100/60` and hover `hover:bg-ink-100/80`: no stripes, no hover;
   - `layout/Topbar.tsx` `bg-surface/85` with `backdrop-blur-md`: transparent header background.

   Fix (tested on a scratch config with the same Tailwind version): store channels (`--flora-ink-900: 26 26 26;`) and map
   `ink: { 900: "rgb(var(--flora-ink-900) / <alpha-value>)" }`. This is the single most important change before any
   retheme, because the redesign's "softer borders, quieter accents" depend on tints.

2. **High: destructive-button styling is silently overridden.**
   `ConfirmDialog` renders `<Button className="bg-alert hover:bg-alert">`, and `Button`'s primary variant already has
   `bg-primary hover:bg-primary-dark`. In the generated stylesheet `.bg-primary` comes after `.bg-alert` (lines 1799 vs 1763
   of the build) and `.hover:bg-primary-dark` after `.hover:bg-alert`, so the **primary green wins**, per Tailwind's rule
   that stylesheet order, not attribute order, decides. The same pattern appears in `pages/products/ProductDetailPage.tsx`
   (lines 512, 602, 855) and `pages/platform/PlatformStorePage.tsx` (163, 184, 346, 545); for `border-alert text-alert`
   on an outlined button, `.border-ink-300` and `.text-ink-800` also come later, so those "danger" buttons render neutral.
   The `text` variant has the same problem: `pages/products/ProductDetailPage.tsx` (~line 855) and
   `pages/platform/PlatformStorePage.tsx` (~line 545) pass `className="text-alert hover:text-alert"` to
   `<Button variant="text">`, whose own classes are `text-primary hover:text-primary-dark`. In the build `.text-primary`
   (line 2273) comes after `.text-alert` (2229) and `.hover:text-primary-dark` (2756) after `.hover:text-alert` (2744),
   so these "delete"-style text buttons render **green**, the same as harmless actions.
   Fix: a `danger` (and `danger-outlined`) variant in `Button`'s `VARIANT_CLASSES`, and a rule against colour classes in
   `className` on design-system components.

3. **High (a11y): `Tabs` cannot be operated by keyboard.**
   `components/ui/Tabs.tsx` sets `tabIndex={selected ? 0 : -1}` on tabs but has no arrow-key handler, so keyboard users can
   reach only the selected tab. The panel has `role="tabpanel"` without `aria-labelledby`, tabs have no `aria-controls`,
   and the `tablist` is labelled with the active tab's label. Compare the APG requirements quoted in §3.5. Fix: the compound
   version in §3.5 (or a headless primitive).

4. **Medium: hard-coded English and missing tokens.**
   `Breadcrumbs` uses `aria-label="Breadcrumb"` (not translated; the project rule says every UI string goes through i18n).
   z-index values are ad hoc (`z-10`, `z-20`, `z-30`, `z-40`, `z-50`, `z-[1]` across `Modal`, `Drawer`, `Toast`,
   `CommandPalette`, `OfflineBanner`, `Topbar`, `Sidebar`, `SyncFab`, `OrdersBulkBar`): an overlay scale belongs in tokens (doc 06).

5. **Medium: target sizes versus the written contract.** `UI_PLAN.md` §5 says touch targets ≥ 44px; `Button` sizes are
   `h-8` (32px) and `h-10` (40px). `IconButton` is `h-11 w-11` (44px). 32px still clears the WCAG 2.2 AA minimum of 24px
   **(unverified here; doc 10)**, so this is a contract mismatch, not necessarily a WCAG failure. A density system should
   make the decision explicit.

### 5.5 Retheme readiness (input for Phase B)

Owner direction: softer, calmer light theme; keep green `#006b3f` and gold `#c5a34d`; lower-glare background; softer
borders; quieter accents; WCAG AA text contrast; clearer type scale; scannable tables; compact/comfortable toggle.

| Question | Answer today | Consequence |
|---|---|---|
| Can colours change in one place? | **Mostly yes.** No raw hex in components (11 hex strings in `.tsx`, all in the logo, comments or the login scene); no raw Tailwind palette classes (`gray-*`, `slate-*` …) found. | Changing `--flora-*` values restyles most of the app. |
| Can *roles* change without touching components? | **No.** Components use primitive steps directly (`text-ink-600` for muted text, `border-ink-200` for borders, `bg-ink-100` for hover). | "Softer borders" means editing `--flora-ink-200`, which also changes every other use of ink-200 (e.g. disabled backgrounds, skeletons). Add semantic tokens first. |
| Do tints work? | **No** before the 2026-12-12 fix (§5.4.1); the fix adds channel variables (see the §5.4 status note). | Check visually that the fix works before designing tints, or the new design's soft fills will not render. |
| Is the type scale tokenised? | In Tailwind config only (`text-body2`, `text-caption` …). Used consistently: no `text-sm`/`text-xs` utilities found; 6 arbitrary `text-[…]` values. | Easy to retune centrally; move to CSS variables if density should change type size. |
| Density? | None. Heights (`h-8`, `h-10`, `h-11`) and paddings are literal in components; tables have no density setting, and most tables bypass `DataTable`. | Add density tokens (§3.12), route tables through one component, then add the toggle. |
| White-on-dark sidebar | `layout/Sidebar.tsx` uses `bg-primary-darkest` with `text-white/70`, `text-white/45`, `hover:bg-white/10` (these *do* generate CSS, as they are not var-based). | A lighter sidebar is a contained change in one file, but its muted-text contrast must be rechecked (`white/45` on `#003520` was not measured). |
| Shadows / radii | Tailwind config only; `Button` primary has an inline arbitrary shadow with `rgba(…)`. | Fine to retune; move the button shadow to a token. |

### 5.6 Recommendations (ordered)

Each item is a Phase B candidate needing owner approval; none is done in Phase A.

1. **Fix the colour variable format** (channels + `<alpha-value>`). *Applied 2026-12-12 (uncommitted), in a different form; see the §5.4 status note.* Small, mechanical, high impact; verify visually that
   scrims, pills, zebra rows and focus rings appear. Do it before any colour work.
2. **Add a semantic token layer** (`--color-text`, `--color-text-muted`, `--color-border`, `--color-border-subtle`,
   `--color-surface`, `--color-surface-sunken`, `--color-action`, `--color-danger`, `--color-focus`), map Tailwind names to
   it, and migrate components from `ink-*` steps. Then the retheme edits only the mapping. Check AA contrast per token pair.
3. **Add `danger` variants to `Button`** (*applied 2026-12-12, uncommitted; see the §5.4 status note*) and stop colour overrides through `className` on design-system components
   (a lint rule or review checklist).
4. **Rebuild `Tabs` as a compound, APG-conformant component** (§3.5), supporting controlled and uncontrolled use.
   *The 2026-12-12 fix (uncommitted) made the existing `Tabs` keyboard-accessible but kept its `items` API (see the §5.4 status note); the compound rebuild is still open.*
5. **Extract a `DialogFrame`** shared by `Modal`, `Drawer` and `ConfirmDialog`; move the close icon to the icon set.
6. **Make `DataTable` (or a successor) the real table for list pages**: support selection, row activation, infinite
   footer and density, so `OrdersTable` and others can use it. This is where "scannable tables" and the density toggle land.
7. **Add `lib/hooks/`** with `useCan`, `useDebouncedValue`, and later `useMediaQuery` (doc 08); replace inline permission reads.
8. **Fix the three cross-feature page imports**: move `NewTicket` and `ProductThumb` into exported component files, and
   add an import-boundary lint rule mirroring the API's `context-map.test.ts`.
9. **Split the 600–900-line pages** along the §3.14 recipe, starting with `ProductDetailPage.tsx` and `PlatformStorePage.tsx`.
10. **Token gaps**: z-index scale, density tokens, motion durations, the button shadow; translate the breadcrumb label;
    reconcile `UI_PLAN.md` with `globals.css`.
11. **A component catalogue route** (or Storybook, if doc 11 justifies the dependency) showing every component in every
    state, in both directions (RTL/LTR) and both densities, as the visual reference for Phase B.

---

## 6. Pitfalls

| Pitfall | Why it hurts | Instead |
|---|---|---|
| Atomic folders (`atoms/`, `molecules/`) in an app | Classification debates; a feature scattered across folders | Feature folders + flat `components/ui` |
| A `show*` boolean prop for every variation | Giant conditional component | Slots and composition (§3.8, §3.9) |
| Leaf components reading raw session/permissions | P logic spread everywhere; untestable | `useCan()` near the element; pass booleans |
| Business rules inside JSX `.filter().map()` | Untested, invisible rules | Pure descriptor functions with unit tests (§3.14) |
| Several booleans for mutually exclusive dialogs | Impossible states become possible | One union state (doc 03) |
| `cloneElement` for compound components | Breaks when parts are wrapped | Context (react.dev *cloneElement* alternatives) |
| Switching a component between controlled and uncontrolled | Lost updates, React warnings | Decide at mount; `useControllableState` |
| One giant context | Every consumer re-renders on every change | One concern per provider; split state/dispatch |
| Context default that silently no-ops | Bugs hide (toast lost) | Throw when the provider is missing |
| Overriding design-system colours with `className` | Stylesheet order decides; often the override loses (§5.4.2) | Variants as props |
| `var(--x)` with hex values in Tailwind 3 colours | Opacity modifiers emit nothing (§5.4.1) | Channel variables + `<alpha-value>` |
| Primitive tokens in components | Retheme changes unrelated places | Semantic tokens |
| Lifecycle hooks (`useMount`) | Ignore dependencies; linter cannot help | Purpose-named hooks (react.dev) |
| `forwardRef` in new React 19 code | Unnecessary there, slated for deprecation | `ref` as a prop (React 19 only); keep `forwardRef` on React 18 (SATURN) |
| Treating headless libraries as "a11y done" | `asChild` with a non-focusable child breaks it | Test with keyboard and a screen reader (doc 10) |
| Hiding by UI gating and calling it security | Anyone can call the API | Server checks + RLS (doc 04) |

---

## 7. Sources

Fetched for this document (official first):

- react.dev, *Sharing State Between Components* (controlled/uncontrolled, single source of truth): https://react.dev/learn/sharing-state-between-components
- react.dev, *Reusing Logic with Custom Hooks*: https://react.dev/learn/reusing-logic-with-custom-hooks
- react.dev, *Passing Data Deeply with Context*: https://react.dev/learn/passing-data-deeply-with-context
- react.dev, *Thinking in React*: https://react.dev/learn/thinking-in-react
- react.dev, *cloneElement* (pitfall and alternatives): https://react.dev/reference/react/cloneElement
- react.dev, *forwardRef* (React 19 note): https://react.dev/reference/react/forwardRef
- react.dev blog, *React v19* (ref as prop, `<Context>` as provider, ref cleanup): https://react.dev/blog/2024/12/05/react-19
- W3C WAI-ARIA Authoring Practices, *Tabs Pattern*: https://www.w3.org/WAI/ARIA/apg/patterns/tabs/
- Radix Primitives, *Introduction*: https://www.radix-ui.com/primitives/docs/overview/introduction
- Radix Primitives, *Composition* (`asChild`): https://www.radix-ui.com/primitives/docs/guides/composition
- Headless UI, *Tabs*: https://headlessui.com/react/tabs
- Tailwind CSS, *Styling with utility classes* (conflicting classes; current v4 docs, the rule is the same in v3): https://tailwindcss.com/docs/styling-with-utility-classes
- Tailwind CSS v3, *Customizing Colors* (CSS variables as channels): https://v3.tailwindcss.com/docs/customizing-colors
- Tailwind CSS blog, *Tailwind CSS v3.1* (the `<alpha-value>` placeholder): https://tailwindcss.com/blog/tailwindcss-v3-1
- Brad Frost, *Atomic Web Design* (definitions of the five stages): https://bradfrost.com/blog/post/atomic-web-design/

Found via search, not fetched (claims marked unverified in the text):

- W3C Design Tokens Community Group, *Design Tokens Format Module 2025.10* (Final Community Group Report): https://www.w3.org/community/reports/design-tokens/CG-FINAL-format-20251028/
- Announcement, *Design Tokens specification reaches first stable version*: https://www.w3.org/community/design-tokens/2025/10/28/design-tokens-specification-reaches-first-stable-version/
- Dan Abramov, *Presentational and Container Components* (Medium returned 403): https://medium.com/@dan_abramov/smart-and-dumb-components-7ca2f9a7c7d0
- Brad Frost, *Atomic Design*, chapter 2 (timed out): https://atomicdesign.bradfrost.com/chapter-2/
- Storybook docs (timed out; no claims relied on): https://storybook.js.org/docs/writing-stories

Repository evidence (read 2026-12-12): `saturn/apps/web/src/styles/globals.css`, `saturn/apps/web/tailwind.config.ts`,
`saturn/apps/web/UI_PLAN.md`, `saturn/apps/web/src/components/ui/{Button,IconButton,Input,Select,Card,Modal,Drawer,useDialog,ConfirmDialog,DataTable,Tabs,StatusPill,Breadcrumbs,EmptyState,Toast,index}.ts(x)`,
`saturn/apps/web/src/app/providers.tsx`, `saturn/apps/web/src/layout/{AppShell,Sidebar,nav-model}.ts(x)`,
`saturn/apps/web/src/pages/orders/{OrdersPage,OrderDetailPage,OrdersTable}.tsx`, plus `grep`/`wc` counts over `src/`
and a Tailwind CLI build of the project's CSS.
