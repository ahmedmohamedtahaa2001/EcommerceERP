# 02 — Conditional Rendering and Visibility

> **Batch 1 · Domain A (conditional rendering), with the visibility half of I.**
> Answers the *WHAT* and *WHEN* of the central question: given the current data,
> state and user, **which** UI does a component produce, and **how** does a piece
> of UI appear and disappear: removed, hidden, or kept alive in the background?

**Related docs**

| Doc | Why you would jump there |
|---|---|
| [01 UI Architecture Fundamentals](01-UI-ARCHITECTURE-FUNDAMENTALS.md) | Composition, compound and headless components, "avoid giant conditional components". This doc shows the *render-level* tools; 01 shows how to structure components so you need fewer of them. |
| [03 UI State Management & State Machines](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md) | Where the conditions come from: status enums instead of booleans, state machines. A lookup map (§4.4) is the rendering half of a state machine. |
| [04 Role-Based UI & Permissions](04-ROLE-BASED-UI-AND-PERMISSIONS.md) | Permission-based conditions. **UI gating is never authorization** (glossary, RESEARCH_PLAN §4). |
| [05 Routing & Navigation](05-ROUTING-AND-NAVIGATION-ARCHITECTURE.md) | Route-level conditions: guards, redirects, lazy routes. |
| [06 Modals, Drawers & Overlays](06-MODALS-DRAWERS-AND-OVERLAY-MANAGEMENT.md) | Full overlay lifecycle, focus trap, `<dialog>`, `popover`. This doc covers only portals and the mount/hide choice. |
| [07 Forms & Interaction States](07-FORMS-AND-INTERACTION-STATES.md) | Conditional fields, resetting forms with `key`. |
| [08 Responsive & Adaptive UI](08-RESPONSIVE-AND-ADAPTIVE-UI.md) | Hiding by viewport: CSS media queries vs JS `matchMedia`. |
| [09 Dynamic & Server-Driven UI](09-DYNAMIC-AND-SERVER-DRIVEN-UI.md) | Depth on config-, schema- and server-driven rendering (only an overview here, §4.12). |
| [10 Accessibility & Rendering Performance](10-ACCESSIBILITY-AND-RENDERING-PERFORMANCE.md) | Reconciliation, re-render cost, live regions, focus management in depth. |
| [11 Production UI Architecture](11-PRODUCTION-UI-ARCHITECTURE.md) | How these choices land in SATURN's layers. |
| [README](README.md) | Index and decision cheat-sheet. |

**Versions.** SATURN runs **React 18.3** (`apps/web/package.json`: `"react": "^18.3.1"`,
`"@types/react": "^18.3.12"`). Every example is React 18-compatible TypeScript
unless it carries a **React 19** label.

**Glossary (from RESEARCH_PLAN §4, used exactly):**
**Mounted** = in the React tree, state exists. **Rendered visible** = mounted and
its DOM is shown. **Hidden** = mounted, but its DOM is not shown (CSS / `hidden`).
**Unmounted** = not in the tree, state gone.

---

## Contents

1. [Mental model](#1-mental-model)
2. [The four lifecycles: not rendered, hidden, unmounted, kept alive](#2-the-four-lifecycles-not-rendered-hidden-unmounted-kept-alive)
3. [Position, `key`, and when React keeps or resets state](#3-position-key-and-when-react-keeps-or-resets-state)
4. [Choosing *what* to render: techniques](#4-choosing-what-to-render-techniques)
5. [Choosing *how* to show and hide: visibility techniques](#5-choosing-how-to-show-and-hide-visibility-techniques)
6. [Portals (`createPortal`)](#6-portals-createportal)
7. [Comparison tables](#7-comparison-tables)
8. [In SATURN](#8-in-saturn)
9. [Pitfalls checklist](#9-pitfalls-checklist)
10. [Sources](#10-sources)

---

## 1. Mental model

A React component is a function from *inputs* (props, state, context, server
data) to a *description* of UI. "Conditional rendering" is just ordinary
JavaScript control flow inside that function. React's documentation says so
directly: "In React, you control branching logic with JavaScript"
([react.dev, Conditional Rendering](https://react.dev/learn/conditional-rendering)).

Two separate decisions are hidden inside every "show this when …":

1. **Selection: what goes into the tree?** (if/else, ternary, `&&`, lookup
   maps, early returns, dynamic component choice, config/schema.) This decides
   *which components exist*, and therefore which state exists.
2. **Presentation: is what is in the tree visible?** (`hidden`, `display:none`,
   `visibility:hidden`, `inert`, `content-visibility`, `<Activity>`.) This
   decides *whether existing DOM is shown, focusable and announced*.

Mixing the two up causes most of the bugs in this area: a form that "forgets"
its draft when a tab is switched (selection used where presentation was
wanted), or a closed panel whose buttons are still reachable by Tab
(presentation done with opacity only).

```mermaid
flowchart TD
    I["Inputs: props, state, context,<br/>server data, permissions, URL"] --> S{"1. Selection<br/>Should this component<br/>be in the tree?"}
    S -- "no" --> N["Not rendered / unmounted<br/>state, effects, refs, DOM: gone"]
    S -- "yes" --> W{"Which component / variant?<br/>if-else, ternary, map, registry"}
    W --> P{"2. Presentation<br/>Should its DOM be shown?"}
    P -- "yes" --> V["Rendered visible"]
    P -- "no, keep everything" --> H["Hidden: CSS display none,<br/>hidden attribute<br/>state, effects, DOM kept"]
    P -- "no, but keep its layout space" --> VH["Hidden: visibility:hidden<br/>not drawn, space kept,<br/>state + effects kept"]
    P -- "no, keep state,<br/>pause effects (React 19.2+)" --> A["Activity mode=hidden<br/>state + DOM kept, effects cleaned up"]
    P -- "visible but not interactive" --> IN["inert<br/>(drawn, not focusable,<br/>not in a11y tree)"]
```

Rule of thumb used throughout this doc:

- If the user **will not come back** to it soon, or it must start fresh → **unmount** (selection).
- If the user **will come back** and must find it as they left it → **hide** (presentation) or **lift the state up**.
- If it must be **seen but not used** (behind a modal) → **`inert`**.

---

## 2. The four lifecycles: not rendered, hidden, unmounted, kept alive

This is the dedicated "mount vs hide" section. The four cases below are
different things, even though on screen all of them can look like "the panel
is not there".

| Case | What the code looks like | React tree | State (`useState`, `useReducer`) | Effects | Refs | DOM | Focus | Accessibility tree |
|---|---|---|---|---|---|---|---|---|
| **A. Never rendered** | `{open ? <Panel/> : null}` and `open` was always false | Not present | Never created | Never ran | `null` | No nodes | Cannot be focused | Absent |
| **B. Mounted → unmounted** | `open` goes from true to false in the same code | Removed | **Destroyed** (re-mount starts from initial values) | **Cleanup runs** | Set to `null` | **Nodes removed** | If focus was inside, the focused node is gone; focus falls back to `<body>` (see note 1) | Removed |
| **C. Mounted, hidden with CSS / `hidden`** | `<Panel hidden={!open}/>` or `className={open ? "" : "hidden"}` | Present | **Kept** | **Keep running** (subscriptions, timers, polling continue) | Point at live (hidden) nodes | **Kept** (in the document, not displayed) | `display:none`, `hidden`, `visibility:hidden` content is not focusable | `display:none` and `hidden`: removed; `visibility:hidden`: removed (MDN) |
| **D. Kept alive: `<Activity mode="hidden">`** **(React 19.2+)** | `<Activity mode={open ? "visible" : "hidden"}><Panel/></Activity>` | Present | **Kept** | **Cleaned up while hidden, re-created when visible** | Kept | **Kept**, hidden with `display: none` | Not focusable (`display:none`) | Removed (`display:none`) |

Plus a fifth, related case:

| Case | Code | State / effects / DOM | Focus | Accessibility tree |
|---|---|---|---|---|
| **E. Mounted, visible, but `inert`** | `<main inert>` behind an open dialog | All kept and visible | Not focusable, no click events | Removed from the accessibility tree (MDN) |

Facts behind the table, with sources:

- **B (unmount).** "React preserves a component's state for as long as it's
  being rendered at its position in the UI tree. If it gets removed, or a
  different component gets rendered at the same position, React discards its
  state" ([react.dev, Preserving and Resetting State](https://react.dev/learn/preserving-and-resetting-state)).
- **C (CSS hiding)** is one of the three ways react.dev lists to keep a removed
  component's state: "render *all* chats instead of just the current one, but
  hide all the others with CSS". It warns this can be slow when hidden trees are
  large (same page).
- **D (`<Activity>`).** "When an Activity boundary is hidden, React will
  visually hide its children using the `display: "none"` CSS property. It will
  also destroy their Effects, cleaning up any active subscriptions." "When the
  boundary becomes visible again, React will reveal the children with their
  previous state restored, and re-create their Effects"
  ([react.dev, `<Activity>`](https://react.dev/reference/react/Activity)).
- **`display:none`** "will remove it from the accessibility tree"
  ([MDN, display](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/display)).
- **`visibility:hidden`** removes the element and descendants from the
  accessibility tree and the element cannot receive focus
  ([MDN, visibility](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/visibility)).
- **`inert`**: cannot be focused, no click events, excluded from the
  accessibility tree, not found by find-in-page, text not selectable
  ([MDN, inert](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/inert)).

**Note 1 — focus after unmount.** When the focused element is removed, browsers
move focus to the document body (behaviour of the HTML focus-fixup rule;
*not re-fetched for this doc, (unverified) as a citation*). Practically: a
keyboard user who pressed "Delete" on a row that then disappears is thrown to
the top of the page. Fix by moving focus deliberately (to the next row, or to
the list heading) before or right after the removal. Dialogs do this through
"focus returns to the element that invoked the dialog"
([WAI-ARIA APG, Dialog (Modal) Pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)).

**Note 2 — `aria-describedby` still works on hidden content.** Content hidden
with `display:none` or `hidden` that is referenced by a visible element's
`aria-describedby` / `aria-labelledby` is still used for the description
(MDN, display; MDN, hidden). This is a legitimate use of hidden DOM.

```mermaid
stateDiagram-v2
    [*] --> NotRendered: condition false at first render
    NotRendered --> MountedVisible: condition true (mount: state init, effects run)
    MountedVisible --> Unmounted: removed from tree (cleanup, state destroyed)
    Unmounted --> MountedVisible: condition true again (fresh state)
    MountedVisible --> HiddenCSS: CSS display none / hidden attr
    HiddenCSS --> MountedVisible: show again (same state, effects never stopped)
    MountedVisible --> ActivityHidden: Activity mode=hidden (React 19.2+)
    ActivityHidden --> MountedVisible: mode=visible (same state, effects re-created)
    MountedVisible --> Inert: inert attribute set
    Inert --> MountedVisible: inert removed
    MountedVisible --> Remounted: key changes
    Remounted --> MountedVisible: fresh state at same position
```

### 2.1 Which one should I choose?

```mermaid
flowchart TD
    Q1{"Must the user see it right now?"} -- yes --> Q2{"Must they be able to<br/>interact with it?"}
    Q2 -- yes --> VIS["Render visible"]
    Q2 -- "no (behind a modal,<br/>read-only preview)" --> INERT["inert (or disabled for one control)"]
    Q1 -- no --> Q3{"Will they come back and expect<br/>it exactly as they left it?<br/>(draft, scroll, video position)"}
    Q3 -- no --> UNMOUNT["Unmount: ternary / &&<br/>Cheapest, freshest"]
    Q3 -- yes --> Q4{"Is the state small and<br/>easy to lift?"}
    Q4 -- yes --> LIFT["Lift state up (parent / URL / storage)<br/>then unmount"]
    Q4 -- no --> Q5{"React 19.2+ available?"}
    Q5 -- yes --> ACT["Activity mode=hidden<br/>(effects paused)"]
    Q5 -- no --> CSS["Hide with CSS / hidden attribute<br/>(effects keep running)"]
```

react.dev's own ranking for keeping state of removed components: lifting state
up is "the most common solution"; CSS hiding is "simple" but can be slow for
large trees; saving to another source like `localStorage` survives even page
closes (Preserving and Resetting State, DeepDive).

### 2.2 Worked example: the same panel, three lifecycles

```tsx
import { useEffect, useLayoutEffect, useRef, useState } from "react";

function NotesPanel() {
  const [draft, setDraft] = useState("");
  // "Latest ref" pattern: the interval reads the newest draft without being
  // restarted on every keystroke. The ref is updated in an effect, not during
  // render (react.dev, useRef: do not write ref.current during rendering).
  const draftRef = useRef(draft);
  useLayoutEffect(() => {
    draftRef.current = draft;
  });
  useEffect(() => {
    const id = window.setInterval(() => console.log("autosave", draftRef.current), 5000);
    return () => window.clearInterval(id);
  }, []); // one interval per mount
  return (
    <label>
      Notes
      <textarea value={draft} onChange={(e) => setDraft(e.target.value)} />
    </label>
  );
}

export function Unmounting({ open }: { open: boolean }) {
  // Closing destroys `draft` and clears the interval.
  return open ? <NotesPanel /> : null;
}

export function CssHidden({ open }: { open: boolean }) {
  // Closing keeps `draft`; the interval KEEPS RUNNING while hidden.
  return (
    <div hidden={!open}>
      <NotesPanel />
    </div>
  );
}

// React 19.2+ only. Not available in SATURN (React 18.3).
// import { Activity } from "react";
// export function KeptAlive({ open }: { open: boolean }) {
//   // Closing keeps `draft`; the interval is CLEARED while hidden and
//   // re-created when shown.
//   return (
//     <Activity mode={open ? "visible" : "hidden"}>
//       <NotesPanel />
//     </Activity>
//   );
// }
```

---

## 3. Position, `key`, and when React keeps or resets state

Selection techniques interact with state through one rule:
**state belongs to a position in the tree, not to the JSX tag**
("React associates each piece of state it's holding with the correct component
by where that component sits in the render tree";
"it's the position in the UI tree—not in the JSX markup—that matters to React!"
— [react.dev, Preserving and Resetting State](https://react.dev/learn/preserving-and-resetting-state)).

| Situation | Result |
|---|---|
| Same component type, same position, different props | **State preserved** |
| Different component type at the same position | **State of the whole subtree reset** |
| Same type but a wrapper element changes (`<section>` → `<div>`) | **Subtree reset** |
| Same type, same position, **different `key`** | **Reset** ("You can force a subtree to reset its state by giving it a different key") |
| Component *defined inside* another component | **Reset on every parent render** (new type each time) |

### 3.1 The ternary that silently shares state

JSX fragments (inside a component's `return`; `Counter` is react.dev's
example component):

```tsx
// Both branches render <Counter/> at the SAME position, so the count is
// shared when `isPlayerA` flips. Usually a bug.
{isPlayerA ? <Counter person="Taylor" /> : <Counter person="Sarah" />}

// Fix 1: different keys → separate state.
{isPlayerA ? (
  <Counter key="Taylor" person="Taylor" />
) : (
  <Counter key="Sarah" person="Sarah" />
)}

// Fix 2: different positions (two slots; one is always `false`).
{isPlayerA && <Counter person="Taylor" />}
{!isPlayerA && <Counter person="Sarah" />}
```

(Both fixes are the two options react.dev gives.)

### 3.2 Resetting a form when the record changes: `key`, not an effect

```tsx
import { useEffect, useState } from "react";

interface Member { id: string; fullName: string | null; email: string }

// ❌ Resets in an effect: first renders with the OLD values, then again.
function EditFormEffect({ member }: { member: Member }) {
  const [email, setEmail] = useState(member.email);
  useEffect(() => setEmail(member.email), [member]);
  return <input value={email} onChange={(e) => setEmail(e.target.value)} />;
}

// ✅ Key the component by the record id: React throws the old instance away.
function EditForm({ member }: { member: Member }) {
  const [email, setEmail] = useState(member.email); // initial value only
  return <input value={email} onChange={(e) => setEmail(e.target.value)} />;
}

function Page({ member }: { member: Member }) {
  return <EditForm key={member.id} member={member} />;
}
```

react.dev on the effect version: "This is inefficient because `ProfilePage` and
its children will first render with the stale value, and then render again"; on
the `key` version: "Whenever the key … changes, React will recreate the DOM and
reset the state of the … component and all of its children"
([You Might Not Need an Effect](https://react.dev/learn/you-might-not-need-an-effect)).

### 3.3 `key` facts worth remembering

- "keys are not globally unique. They only specify the position *within the
  parent*" (react.dev). Two siblings need distinct keys; cousins do not.
- A key change **unmounts then mounts**: effects clean up and re-run, refs
  reset, DOM is recreated, focus inside is lost, CSS enter animations replay.
  That is why `key={location.pathname}` is a cheap way to replay a page
  animation, and also why it throws away all page state (see §8.6).
- Never use `Math.random()` or `Date.now()` as a key: a new key every render
  means a remount every render.
- Array index as key is only safe for lists that never reorder, insert or
  delete in the middle (otherwise state "moves" between rows).

### 3.4 Never define components inside components

```tsx
import { useState } from "react";

function Parent() {
  const [n, setN] = useState(0);
  // ❌ New component TYPE each render → Field's state resets on every click.
  function Field() {
    const [text, setText] = useState("");
    return <input value={text} onChange={(e) => setText(e.target.value)} />;
  }
  return (
    <>
      <Field />
      <button onClick={() => setN(n + 1)}>{n}</button>
    </>
  );
}
```

react.dev: "always declare component functions at the top level, and don't nest
their definitions." The same bug appears with a lookup map built *inside* a
component from inline arrow components (`const views = { a: () => <A/> }` then
`<views[k] />`): move the map to module scope (§4.4).

---

## 4. Choosing *what* to render: techniques

Each technique answers the same questions: **how it works · use · avoid ·
rendering implications · a11y · maintainability · performance**, plus a
production example. The "10 questions" of the plan template map onto these
(what/problem/internals → "How it works"; trade-offs and interactions are
folded into "Avoid" and "Rendering").

### 4.1 `if` / `else` with a variable

```tsx
import type { ReactNode } from "react";

type Props = { order: { status: string; isCod: boolean } };

export function PaymentBadge({ order }: Props) {
  let content: ReactNode;
  if (order.status === "cancelled") {
    content = <span className="text-ink-500">Cancelled</span>;
  } else if (order.isCod) {
    content = <span className="text-warning">Cash on delivery</span>;
  } else {
    content = <span className="text-success">Paid</span>;
  }
  return <div className="badge">{content}</div>;
}
```

- **How it works.** Plain JavaScript statements choose a value before the JSX
  is returned. react.dev: "This style is the most verbose, but it's also the
  most flexible."
- **Use** when there are 3+ branches, branches need intermediate variables, or
  a ternary would nest.
- **Avoid** when a single inline ternary is clearer (two short branches).
- **Rendering.** Different element types per branch reset state at that
  position (§3). Here all branches are `<span>`, so the DOM node is reused.
- **A11y.** Neutral. Make sure each branch carries the same semantics (here the
  text itself is the label, not only colour).
- **Maintainability.** High: debuggable, lint-friendly, no JSX gymnastics.
- **Performance.** Same as any render; no cost of its own.

### 4.2 Ternary `cond ? a : b`

- **How it works.** An expression, so it fits inside JSX. react.dev: "This
  style works well for simple conditions, but use it in moderation. If your
  components get messy with too much nested conditional markup, consider
  extracting child components."
- **Use** for two-way choices and as the **safe replacement for `&&`**:
  `cond ? <X/> : null`. This is the pattern SATURN uses almost everywhere (§8.1).
- **Avoid** nesting more than one level (`a ? b : c ? d : e`). Use a lookup map
  or `if`.
- **Rendering.** Both branches at the same position: same type keeps state,
  different type resets (§3.1).
- **A11y / maintainability / performance.** Neutral / good when flat, poor when
  nested / no cost.
- **Interactions.** Combines with `key` (§3.1) when both branches are the same
  component; replaced by a lookup map (§4.4) once there are 3+ branches.
- **Production example.** SATURN `components/ui/Modal.tsx`:
  `{footer !== undefined ? <div …>{footer}</div> : null}`.

### 4.3 Logical `&&` and the `0` / `NaN` pitfall

JSX fragments (`unread: number`, `average: number`, `Badge` any component):

```tsx
// ❌ When unread === 0 this renders the text "0".
{unread && <Badge>{unread}</Badge>}

// ❌ When average is NaN (0 / 0) this renders "NaN".
{average && <span>{average.toFixed(1)}</span>}

// ✅ Make the left side a real boolean …
{unread > 0 && <Badge>{unread}</Badge>}
{Number.isFinite(average) && average !== 0 && <span>{average.toFixed(1)}</span>}

// ✅ … or use a ternary with null (SATURN's convention).
{unread > 0 ? <Badge>{unread}</Badge> : null}
```

- **How it works.** `a && b` evaluates to `a` when `a` is falsy, else `b`.
  "React considers `false` as a 'hole' in the JSX tree, just like `null` or
  `undefined`, and doesn't render anything in its place." But "if the left side
  is `0`, then the whole expression gets that value (`0`), and React will
  happily render `0` rather than nothing" — "Don't put numbers on the left side
  of `&&`" ([react.dev](https://react.dev/learn/conditional-rendering)).
  The same applies to `NaN`, which is falsy but rendered as text. An empty
  string `""` renders an empty text node (nothing visible on the web).
- **Use** with a left side that is *typed* `boolean` (`isOpen`, `x > 0`,
  `items.length > 0`, `value !== null`).
- **Avoid** with numbers, `.length`, array elements, or anything whose type
  could be `number`. `react/jsx-no-leaked-render` (eslint-plugin-react) flags
  these and can auto-fix to `!!x &&` or a ternary
  ([rule docs](https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/jsx-no-leaked-render.md)).
  SATURN's ESLint config does not include eslint-plugin-react today.
- **Rendering.** `false`/`null`/`undefined` are holes: siblings keep their
  positions, so state of siblings is stable whether the hole is filled or not.
- **A11y.** A leaked `0` is read out by screen readers ("zero") with no context.
- **Maintainability.** Short and readable when the type is boolean; a hidden
  bug otherwise. TypeScript does **not** catch it (`0` is a valid `ReactNode`).
- **Performance.** None.

### 4.4 `switch` and lookup maps (status → component)

```tsx
import type { ComponentType } from "react";

type OrderStatus = "pending" | "confirmed" | "shipped" | "delivered" | "cancelled";

// Module scope: stable component types (see §3.4).
const STATUS_VIEW: Record<OrderStatus, ComponentType<{ orderId: string }>> = {
  pending: PendingActions,
  confirmed: ConfirmedActions,
  shipped: ShippedTracking,
  delivered: DeliveredSummary,
  cancelled: CancelledNotice,
};

export function OrderActions({ status, orderId }: { status: OrderStatus; orderId: string }) {
  const View = STATUS_VIEW[status]; // capitalised so JSX treats it as a component
  return <View orderId={orderId} />;
}

// switch with an exhaustiveness check: adding a status breaks the build here.
function statusLabel(status: OrderStatus): string {
  switch (status) {
    case "pending": return "Waiting for confirmation";
    case "confirmed": return "Confirmed";
    case "shipped": return "With the courier";
    case "delivered": return "Delivered";
    case "cancelled": return "Cancelled";
    default: {
      const never: never = status;
      return never;
    }
  }
}
```

(The five view components are placeholders for any components taking
`{ orderId: string }`.)

- **How it works.** A finite set of states maps to a finite set of outputs.
  `Record<Union, …>` makes TypeScript require an entry for every member.
- **Use** for status-driven UI (order lifecycle, shipment state, query state),
  and as the rendering half of a state machine (see [03](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md)).
- **Avoid** for one or two cases (overkill), or when the branches need very
  different props (the map then needs an adapter layer).
- **Rendering.** Each status maps to a *different component type* at the same
  position, so **switching status resets the view's state**. Usually right
  (the "shipped" view should not inherit the "pending" view's half-typed note).
  If you need shared state, lift it above `OrderActions`.
- **A11y.** Encourage one consistent heading/landmark per view so screen-reader
  users are not disoriented when status changes; announce status changes via a
  live region (doc 10).
- **Maintainability.** Excellent: one table to read, compiler-checked
  exhaustiveness, easy to test each view in isolation.
- **Performance.** O(1) lookup. Keep the map at module scope so component
  identities are stable.

### 4.5 Early return

(`useOrder`, `DetailSkeleton` and `OrderLayout` are placeholders for a
TanStack Query hook and two page components; `ErrorState`/`EmptyState` are
SATURN's `components/ui`.)

```tsx
import { useState } from "react";

export function OrderDetail({ orderId }: { orderId: string }) {
  const query = useOrder(orderId);        // all hooks FIRST
  const [tab, setTab] = useState("items");

  if (query.isLoading) return <DetailSkeleton />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return <EmptyState title="Order not found" />;

  const order = query.data;               // narrowed: defined from here on
  return <OrderLayout order={order} tab={tab} onTab={setTab} />;
}
```

- **How it works.** The function returns before reaching the main JSX. TypeScript
  narrows types after each return, so the "happy path" code needs no `?.`.
- **Use** for loading / error / empty / forbidden states at the top of a
  component. SATURN's `DataTable` and `ProtectedRoute` do exactly this (§8).
- **Avoid** placing a return **before a hook call**. Hooks must be called in
  the same order every render; a conditional return above `useState` breaks
  that rule (eslint-plugin-react-hooks `rules-of-hooks` reports it).
- **Rendering.** Each early return renders a different tree at the component's
  root, so the main tree **unmounts** while loading/erroring. A refetch that
  goes back to `isLoading` will unmount the main tree and lose its local state.
  TanStack Query's `isLoading` is only true when there is no cached data, so
  background refetches do not trigger this; with `placeholderData:
  keepPreviousData`, key changes also keep the old data shown (*behaviour from
  TanStack Query docs, not re-fetched for this doc, (unverified)*).
- **A11y.** Give the skeleton `role="status"`/`aria-busy` and the error
  `role="alert"` so the change is announced (§8.4).
- **Maintainability.** Very high: flat code, each state handled once.
- **Performance.** Cheap; avoids computing the happy path when not needed.

### 4.6 Guard clauses and guard components

A guard clause is an early return whose condition is a *precondition*
(signed in, has permission, feature on). Lifted into a component, it becomes a
**guard component**:

```tsx
import type { ReactNode } from "react";

interface CanProps {
  permission: string;
  children: ReactNode;
  /** What to show instead; default nothing. */
  fallback?: ReactNode;
}

export function Can({ permission, children, fallback = null }: CanProps) {
  const { session } = useSession();
  const allowed = session?.user.permissions?.includes(permission) ?? false;
  return <>{allowed ? children : fallback}</>;
}

// <Can permission="orders:write"><Button>New order</Button></Can>
```

(`useSession` is SATURN's session hook from `lib/auth/store.ts`; examples in
§4.6, §4.9 and §4.10 assume it is imported.)

- **Use** for route guards (`ProtectedRoute`), permission gates, feature flags.
- **Avoid** treating it as security. **UI gating is never authorization**: the
  API must refuse the action anyway (RESEARCH_PLAN §4; depth in
  [04](04-ROLE-BASED-UI-AND-PERMISSIONS.md)).
- **Rendering.** Children are **not rendered at all** when denied (case A):
  their queries never start. Good: no 403 noise. Note that a guard wrapping a
  component whose hooks fire requests is the cheapest way to *avoid* a useless
  request — compare the Dashboard issue in §8.5.
- **A11y.** Decide between *hide* and *disable with explanation* (doc 04). A
  hidden action is invisible to everyone; a disabled one with a reason tells
  people why.
- **Maintainability.** One place to change the rule. Keep the permission
  string in one constant or the nav model.
- **Performance.** Negligible; context read.

### 4.7 Component composition (slots, children)

```tsx
import type { ReactNode } from "react";

interface PageHeaderProps {
  title: string;
  description?: string;
  /** Slot: whatever actions the caller is allowed to show. */
  actions?: ReactNode;
}
```

- **How it works.** The *parent decides* what to put in a slot; the child just
  places it. The child has no conditions of its own about roles or features.
- **Use** to move conditions *out* of shared components and into the page that
  knows the context (SATURN's `PageHeader actions`, `Modal footer`,
  `DataTable footer`). This is the main cure for "giant conditional components"
  (see [01](01-UI-ARCHITECTURE-FUNDAMENTALS.md)).
- **Avoid** when the child must coordinate tightly with the slot content (then
  use a compound component or context, doc 01).
- **Rendering.** The slot element is created by the parent; it re-renders when
  the parent does.
- **A11y.** The child should provide the landmark/heading; the slot provides
  content.
- **Maintainability / performance.** High / neutral.
- **Interactions.** Slots are where guard components (§4.6) and permission
  ternaries go: the page decides, the shared component stays unconditional.
- **Production example.** SATURN `pages/dashboard/DashboardPage.tsx` passes
  `actions={<>{canCreateOrder ? <Button …/> : null}…</>}` into `PageHeader`.

### 4.8 Render props

```tsx
import type { ReactNode } from "react";

interface ListProps<T> {
  items: readonly T[];
  renderItem: (item: T, isHighlighted: boolean) => ReactNode;
  highlightedId: string | null;
  getId: (item: T) => string;
}

export function List<T>({ items, renderItem, highlightedId, getId }: ListProps<T>) {
  return (
    <ul>
      {items.map((item) => (
        <li key={getId(item)}>{renderItem(item, getId(item) === highlightedId)}</li>
      ))}
    </ul>
  );
}
```

- **How it works.** A prop is a function that returns UI; the component calls it
  with data it owns. react.dev's `cloneElement` page presents render props as
  the preferred alternative to `cloneElement` "because it is more explicit"
  ([cloneElement → Alternatives](https://react.dev/reference/react/cloneElement)).
  SATURN's `Column.render?: (row: T) => ReactNode` in `DataTable` is a render prop.
- **Use** when a generic component owns data/state and the caller decides the
  markup per item or per state (tables, virtualized lists, headless widgets).
- **Avoid** for sharing *logic only* (use a custom hook); deep nesting of
  render props ("callback pyramids").
- **Interactions.** Pairs with lookup maps (the render prop can switch on
  status) and with virtualization libraries that call a row renderer.
- **Production example.** SATURN `components/ui/DataTable.tsx`:
  `column.render !== undefined ? column.render(row) : String(row[column.key])`.
- **Rendering.** The function runs during the owner's render. An inline arrow
  is a new function each render, which only matters if a child is memoized.
- **A11y / maintainability / performance.** Neutral / good when shallow /
  cheap.

### 4.9 Higher-order components (HOCs)

```tsx
import type { ComponentType } from "react";

export function withPermission<P extends object>(
  Wrapped: ComponentType<P>,
  permission: string,
) {
  function WithPermission(props: P) {
    const { session } = useSession();
    if (!session?.user.permissions?.includes(permission)) return null;
    return <Wrapped {...props} />;
  }
  WithPermission.displayName = `withPermission(${Wrapped.displayName || Wrapped.name || "Component"})`;
  return WithPermission;
}

// Module scope, never inside a component (§3.4):
export const GuardedExportButton = withPermission(ExportButton, "orders:read");
```

- **How it works.** A function takes a component and returns a new component
  that wraps it.
- **Status.** HOCs still work and are not deprecated, but current react.dev
  teaching reaches for **custom hooks** to share logic and **composition**/
  render props for shared markup. Prefer those in new code.
- **Use** for cross-cutting wrapping of third-party components you cannot
  change, or when a library API expects a component.
- **Avoid** stacking several (props collisions, "wrapper hell" in DevTools,
  harder typing), and **never create an HOC inside render** (new type → state
  reset on every render).
- **Rendering.** Adds one component layer. A guard HOC returning `null` means
  case A (never rendered).
- **A11y / maintainability / performance.** Neutral / lower than hooks /
  one extra component per wrap.

### 4.10 Custom hooks that drive conditions

```tsx
import { useEffect, useState } from "react";

export function usePermission(permission: string): boolean {
  const { session } = useSession();
  return session?.user.permissions?.includes(permission) ?? false;
}

// Simple version: each caller keeps its own copy of the state.
export function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  return online;
}
```

**Preferred shared version** (react.dev's own `useOnlineStatus` example,
[useSyncExternalStore](https://react.dev/reference/react/useSyncExternalStore);
available since React 18):

```tsx
import { useSyncExternalStore } from "react";

function subscribe(callback: () => void): () => void {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

function getSnapshot(): boolean {
  return navigator.onLine;
}

export function useOnlineStatus(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot);
}
```

The browser is the single source of truth; every caller reads the same value
with no per-component state and no tearing.

- **How it works.** Logic and state move into a hook; the component reads a
  value and decides what to render. react.dev: "extract the 'non-visual' logic
  into your own Hook, and use the information returned by your Hook to decide
  what to render" (cloneElement → Alternatives).
- **Use** for every reusable condition: permissions, online status, media
  queries, feature flags, "has unsaved changes".
- **Avoid** hiding *rendering* inside a hook (hooks return data, components
  return UI).
- **Rendering.** Each `useState`-based call has its own state; two components
  calling `useOnline()` keep two copies. `useOnlineStatus()` reads one external
  source instead.
- **A11y / maintainability / performance.** Neutral / excellent, testable /
  depends on the hook; subscriptions belong in effects with cleanup.
- **Interactions.** Hooks feed guard components (§4.6: `<Can>` is a thin
  wrapper over `usePermission`) and query `enabled` flags (§8.5).
- **Production example.** SATURN `layout/OfflineBanner.tsx` inlines the
  online/offline subscription; extracting it as `useOnlineStatus` lets the
  banner, `SyncFab` and forms share one source.

### 4.11 Dynamic component selection

Lookup maps (§4.4) are the static form. The dynamic form picks a component at
runtime from a **registry** by a string coming from data:

```tsx
import { lazy, Suspense, type ComponentType, type LazyExoticComponent } from "react";

type WidgetProps = { config: unknown };
const WIDGETS: Record<string, LazyExoticComponent<ComponentType<WidgetProps>>> = {
  "sales-chart": lazy(() => import("./widgets/SalesChart")),
  "cod-summary": lazy(() => import("./widgets/CodSummary")),
};

export function Widget({ type, config }: { type: string; config: unknown }) {
  const Component = WIDGETS[type];
  if (!Component) return null; // unknown type: render nothing (log it)
  return (
    <Suspense fallback={<div role="status">Loading…</div>}>
      <Component config={config} />
    </Suspense>
  );
}
```

(`React.lazy` needs each module to have a **default export**.)

- **Use** for dashboards/widget registries, plug-in areas, per-channel views.
- **Avoid** when the set is small and known (use a typed map); never
  `eval`/`import()` from an arbitrary server string (security; doc 09).
- **Rendering.** Changing `type` swaps component types → state reset. `lazy`
  must be called at module scope (calling it in render recreates it).
- **A11y.** Every widget needs a heading/label; the Suspense fallback should be
  a status region.
- **Maintainability.** Good with a typed registry and a fallback for unknown keys.
- **Performance.** Code-splits naturally; see doc 10 for Suspense and lazy.

### 4.12 Configuration-, schema- and server-driven rendering (overview)

| Level | Who decides what to render | Example | Depth |
|---|---|---|---|
| **Configuration-driven** | A typed config object in the codebase | SATURN `NAV_SECTIONS` in `layout/nav-model.ts` (labels, routes, icons, required permission) | §8.2, doc 09 |
| **Schema-driven** | A schema (JSON Schema, Zod) describes a form/table; a renderer walks it | A settings form generated from fields | doc 09, doc 07 |
| **Server-driven UI** | The API response names components and their props | A dashboard layout from the server | doc 09 |

- **Common rule.** Data selects among **known, reviewed components**; it never
  ships code. Validate the payload (e.g. Zod) before rendering, and render a
  safe fallback for unknown types.
- **Rendering.** Identical to dynamic selection (§4.11): a different `type` at a
  position resets state, so give list items stable `key`s from the config ids.
- **A11y.** The schema must carry labels, help text and error messages, or the
  generated UI will be unlabelled.
- **Maintainability.** High for many similar screens; low when every screen is
  special (you end up writing a programming language in JSON).
- **Performance.** A thin interpretation layer; usually negligible.

### 4.13 Declarative vs imperative UI

Fragments for comparison (`Panel`, `panelEl` are placeholders):

```tsx
// Declarative (React): describe the UI for the current state.
{isOpen ? <Panel /> : null}

// Imperative (DOM): issue commands to change existing UI.
// panelEl.style.display = isOpen ? "block" : "none";
```

- **How it works.** In React you change *state*; React computes the DOM changes
  (reconciliation, doc 10). Imperative code mutates the DOM directly.
- **Use imperative code** only at the edges React does not model: focusing an
  element, scrolling, measuring, `dialog.showModal()`, playing/pausing media,
  setting `el.inert` in React 18 (§5.5). Do it in effects or event handlers via
  refs.
- **Avoid** imperatively changing anything React also renders (class names,
  children, `style`): the next render overwrites it and the two disagree.
- **Rendering.** Declarative changes go through a render and reconciliation,
  so state, effects and keys behave as in §2–§3. Imperative DOM changes skip
  React entirely: React does not know about them, does not undo them on
  unmount (the node just disappears), and may overwrite them on the next
  commit of the same attribute. Keep each attribute owned by exactly one side.
- **A11y.** Focus management is legitimately imperative; keep it in one hook
  (SATURN's `useDialog`).
- **Maintainability / performance.** Declarative is easier to reason about;
  imperative is occasionally faster for high-frequency visual updates
  (animation), at the cost of clarity.

---

## 5. Choosing *how* to show and hide: visibility techniques

### 5.1 Conditional mounting (`cond ? <X/> : null`)

- **How it works.** The component is created when the condition becomes true
  and destroyed when it becomes false (case B, §2).
- **Use** by default: menus, modals with forms that should start fresh,
  permission-gated widgets, anything expensive that is rarely shown.
- **Avoid** when users toggle back and forth and expect continuity (tabs with
  drafts, a sidebar with scroll position), or when mounting is expensive and
  toggling is frequent.
- **Rendering.** Mount cost on every show; effects re-run; data hooks refetch
  unless cached (TanStack Query serves the cached copy instantly if fresh).
- **A11y.** Nothing to hide from assistive tech: it is simply not there. Manage
  focus on open/close (doc 06).
- **Maintainability.** Simplest mental model: "closed = does not exist".
- **Performance.** Lowest memory; pays mount time on each open.

### 5.2 `hidden` attribute

```tsx
<section id="filters-panel" hidden={!showFilters}>…</section>
<button aria-expanded={showFilters} aria-controls="filters-panel" onClick={toggle}>Filters</button>
```

- **How it works.** HTML global attribute. Browsers "may implement the hidden
  state using `display: none`"; "changing the value of the CSS `display`
  property on a hidden element will override the hidden state. For instance,
  elements styled `display: block` will be displayed despite the `hidden`
  attribute's presence" ([MDN, hidden](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/hidden)).
  React renders `hidden={true}` as the attribute and omits it for `false`.
- **Tailwind trap (verified locally).** Tailwind 3's preflight hides
  `[hidden]` with `[hidden]:where(:not([hidden="until-found"])) { display: none; }`
  (`tailwindcss/src/css/preflight.css`, v3.4.19 in SATURN's `node_modules`).
  That selector has the same specificity as a utility class, and utilities come
  later in the cascade, so **`<div hidden className="flex">` is visible**. Do
  not combine `hidden` with a `display` utility on the same element; toggle the
  class instead, or put `hidden` on a wrapper.
- **`hidden="until-found"`.** Content stays searchable by find-in-page and
  fragment links; the browser fires `beforematch`, removes `hidden`, and
  scrolls to it (MDN). Useful for collapsed FAQ/accordion sections. Browser
  support is narrower than `hidden` (MDN does not mark it Baseline on the page
  fetched; treat as progressive enhancement, *(unverified exact support)*).
- **`until-found` cannot be written in React 18 JSX (verified locally).**
  React 18.3.1 treats `hidden` as a boolean property: any truthy value is
  written as `hidden=""`, so `hidden="until-found"` silently becomes plain
  `hidden` (react-dom 18.3.1 development build). `@types/react` 18.3 types it
  as `hidden?: boolean`, so the string does not type-check either. Use a ref
  and set the attribute yourself, and sync React state from `beforematch`:

  ```tsx
  import { useLayoutEffect, useRef, type ReactNode } from "react";

  export function FindableSection({
    open,
    onReveal,
    children,
  }: {
    open: boolean;
    /** Called when find-in-page or a #fragment reveals the section. */
    onReveal: () => void;
    children: ReactNode;
  }) {
    const ref = useRef<HTMLDivElement | null>(null);
    // Layout effect: runs before paint, so a section that starts closed never
    // flashes visible for one frame.
    useLayoutEffect(() => {
      const el = ref.current;
      if (!el) return;
      if (open) {
        el.removeAttribute("hidden");
        return;
      }
      el.setAttribute("hidden", "until-found");
      // The browser removes `hidden` itself; tell React so state matches.
      const reveal = () => onReveal();
      el.addEventListener("beforematch", reveal);
      return () => el.removeEventListener("beforematch", reveal);
    }, [open, onReveal]);
    // Do not also pass `hidden` in JSX: React would overwrite the attribute.
    return <div ref={ref}>{children}</div>;
  }
  ```

  An inline `onReveal={() => setOpen(true)}` is a new function every render
  and re-runs the effect each time; wrap it in `useCallback`, or keep it in a
  "latest ref" as in §2.2.

  Whether React 19 passes `hidden="until-found"` through natively is
  *(unverified)*; check the React 19 changelog before relying on it.
- **Use** for mounted-but-hidden panels (case C) where semantics matter more
  than animation.
- **Avoid** "to hide content just from one presentation. If something is marked
  hidden, it is hidden from all presentations, including … screen readers"
  (MDN). For "visually hidden but read by screen readers" use a visually-hidden
  utility (`sr-only`), not `hidden`.
- **Rendering.** DOM stays, React state and effects stay running.
- **A11y.** Removed from the accessibility tree and from tab order (it is
  `display:none`). `aria-describedby` may still point to it (MDN).
- **Maintainability.** Semantic and greppable.
- **Performance.** Hidden subtree is not laid out or painted, but React still
  re-renders it on parent updates.

### 5.3 `display: none` (CSS, Tailwind `hidden` class)

- **How it works.** "Turns off the display of an element so that it has no
  effect on layout (the document is rendered as though the element did not
  exist). All descendant elements also have their display turned off"
  ([MDN, display](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/display)).
- **Use** for responsive hiding (`hidden md:flex`, CSS decides by viewport, no
  JS), and for mounted-but-hidden content controlled by a class.
- **Avoid** when the hidden thing runs expensive effects (polling, sockets,
  video): they keep running. Avoid for content that should still be read by
  screen readers.
- **Rendering.** Same as `hidden`: React keeps everything; the browser skips
  layout/paint of the subtree.
- **A11y.** "Using a `display` value of `none` on an element will remove it from
  the accessibility tree" (MDN). Not focusable.
- **Maintainability.** Easy, but class-string conditions (`${open ? "flex" :
  "hidden"}`) grow messy; centralise in a helper (`clsx`/`cn`).
- **Performance.** Cheap to toggle; can't be transitioned (no in-between state)
  without newer CSS features (doc 06 / 08).

### 5.4 `visibility: hidden` (Tailwind `invisible`)

- **How it works.** "The element is not drawn but still takes up its space in
  the layout." It is inherited, but a descendant can set `visibility: visible`
  and reappear. `visibility` animates discretely, so it can be combined with an
  opacity transition to fade out *and then* become non-focusable
  ([MDN, visibility](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/visibility)).
- **Use** when the layout must not jump (reserving space for a toolbar that
  appears on row hover, a spinner slot), and for fade-out transitions.
- **Avoid** when the space should collapse (use `display:none`); avoid relying
  on it if a descendant might set `visibility: visible` (it would leak out).
- **Rendering.** Layout is computed, painting skipped.
- **A11y.** Removed from the accessibility tree and not focusable (MDN).
  **`opacity: 0` alone does neither**: an `opacity-0` button is invisible but
  still focusable and announced. Never hide interactive content with opacity
  only.
- **Maintainability / performance.** Simple / cheap, but layout cost remains.

### 5.5 `inert`

```tsx
// React 18-compatible: set the DOM property imperatively.
import { useEffect, type RefObject } from "react";

export function useInert(ref: RefObject<HTMLElement | null>, inert: boolean): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.inert = inert;
    return () => {
      el.inert = false;
    };
  }, [ref, inert]);
}

// React 19: `inert` is a boolean prop.
// <main inert={dialogOpen}>…</main>
```

- **How it works.** The element and its flat-tree descendants cannot be
  focused, get no click events, cannot be selected or edited, are not found by
  find-in-page, and "are hidden from assistive technologies as they are
  excluded from the accessibility tree." MDN marks `inert` **Baseline widely
  available since April 2023** ([MDN, inert](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/inert)).
  MDN also notes that a modal `<dialog>` opened with `showModal()` escapes the
  inertness of its ancestors. That the rest of the page behind a modal dialog
  should be inert is the APG rule "Windows under a modal dialog are inert"
  ([APG Dialog (Modal) Pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)),
  which `showModal()` implements natively (doc 06).
- **React versions.** React 19 treats `inert` as a boolean attribute; React 18
  does not know it and ignores `inert={true}`, so in JSX it has to be a string
  ([WordPress `inertValue` package docs](https://developer.wordpress.org/block-editor/reference-guides/packages/packages-react-inert-value/);
  third-party, not react.dev). **Verified locally:** SATURN's `@types/react`
  18.3 has no `inert` prop, so even `<main inert="">` fails `tsc`. In SATURN
  only the ref-based hook above works; it is also correct in React 19, because
  `HTMLElement.inert` is a standard DOM property.
- **String trap.** `inert` is an HTML boolean attribute: its *presence* makes
  the element inert, whatever the value. `inert="false"` or `inert=""` both
  make the element inert. Only removing the attribute (or `el.inert = false`)
  turns it off.
- **Use** for the page behind a modal or drawer (instead of `aria-hidden` on
  the background), for a form section that is locked while saving, for an
  off-screen slide-in panel that is still in the DOM.
- **Avoid** for a single control (MDN: `disabled` is generally preferred), and
  for content that should look interactive. MDN: "there is no visual way to
  tell whether or not an element or its subtree is inert … it is your
  responsibility to clearly indicate" it.
- **Rendering.** No React-level effect: visible, mounted, state and effects
  run.
- **A11y.** Better than `aria-hidden` for backgrounds, because `aria-hidden`
  does not stop focus: "`aria-hidden="true"` should not be used on elements that
  can receive focus … it should not be added onto the parent or ancestor of a
  focusable element" ([MDN, aria-hidden](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Attributes/aria-hidden)).
  `inert` removes from the tree *and* blocks focus.
- **Maintainability.** One attribute replaces a hand-written focus trap's
  "outside" half (you still need initial focus and focus return, doc 06).
- **Performance.** None.

### 5.6 `content-visibility`

```css
.order-card {
  content-visibility: auto;
  contain-intrinsic-size: auto 180px; /* placeholder height until first render */
}
```

- **How it works.** `auto` turns on layout, style and paint containment and,
  when the element is "not relevant to the user" (e.g. off-screen), skips
  rendering its contents. Skipped content "must still be available as normal to
  user-agent features such as find-in-page, tab order navigation, etc., and must
  be focusable and selectable as normal." `hidden` skips contents and makes
  them unavailable to find-in-page, tab order, selection and focus ("similar to
  giving the contents `display: none`"). MDN marks the property **Baseline 2024,
  newly available (since September 2024)**
  ([MDN, content-visibility](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/content-visibility)).
- **Use** `auto` for long, static, below-the-fold sections (long reports,
  timelines) to cut initial render cost, with `contain-intrinsic-size` so the
  scrollbar does not jump. The `contentvisibilityautostatechange` event lets
  code stop expensive work (e.g. canvas drawing) while skipped.
- **Avoid** as a substitute for list virtualization with thousands of rows
  (React still creates every row's DOM; doc 10); avoid `content-visibility:
  hidden` where plain `display:none` is clearer.
- **Rendering.** Browser-level only: React still renders and reconciles the
  whole subtree. It saves *browser* style/layout/paint, not React work.
- **A11y.** `auto`: "Off-screen content … remains in the document object model
  and the accessibility tree" (MDN), so it is safe for screen readers.
- **Maintainability.** One CSS rule; needs a reasonable size estimate.
- **Performance.** Can cut first-render layout/paint for long pages; measure
  before and after (no SATURN measurement exists yet).

### 5.7 `<Activity>` (React 19.2+, stable)

**Status (verified on react.dev, 2026-12-12).** `<Activity>` shipped in
**React 19.2** ([React 19.2 blog post, 1 October 2025](https://react.dev/blog/2025/10/01/react-19-2))
and has its own page in the stable React reference
([react.dev/reference/react/Activity](https://react.dev/reference/react/Activity)).
"In React 19.2, Activity supports two modes: `visible` and `hidden`" and "In
the future, we plan to add more modes". **It is not available in React 18.3,
so SATURN cannot use it without upgrading.**

(`TabButtons`, `ItemsPanel` and `NotesPanel` are placeholder components.)

```tsx
// React 19.2+ only
import { Activity, useState } from "react";

export function OrderTabs() {
  const [tab, setTab] = useState<"items" | "notes">("items");
  return (
    <>
      <TabButtons value={tab} onChange={setTab} />
      <Activity mode={tab === "items" ? "visible" : "hidden"}>
        <ItemsPanel />
      </Activity>
      <Activity mode={tab === "notes" ? "visible" : "hidden"}>
        <NotesPanel /> {/* draft survives switching tabs */}
      </Activity>
    </>
  );
}
```

- **How it works.** Props: `children`, `mode` (`'visible' | 'hidden'`, default
  `'visible'`). Hidden: `display: "none"`, Effects destroyed; visible again:
  previous state restored, Effects re-created. While hidden, children "still
  re-render in response to new props, albeit at a lower priority". If it is
  hidden on the first render, children are pre-rendered at low priority
  "without mounting their Effects". react.dev: "conceptually, you should think
  of 'hidden' Activities as being unmounted" (all quotes from the Activity
  reference page).
- **Use** for tabs, side panels and back-navigation where the user expects
  their input/scroll to survive; for pre-rendering the likely next screen.
- **Avoid** wrapping text-only children: "A hidden Activity that just renders
  text will not render anything rather than rendering hidden text". Avoid
  keeping dozens of heavy screens alive (memory).
- **Rendering caveats.** DOM is preserved, so DOM side effects persist: a
  `<video>`, `<audio>` or `<iframe>` keeps playing unless you pause it in an
  effect cleanup (react.dev recommends `useLayoutEffect` for this). Data
  fetched **inside an Effect** is not pre-fetched while hidden; only
  Suspense-enabled sources are ("Activity does not detect data fetched inside an
  Effect"). Use `<StrictMode>` to surface effect bugs (the page recommends it).
- **A11y.** Hidden content is `display:none`, so it leaves the accessibility
  tree and tab order. Focus that was inside is lost when hiding; move it to the
  tab button.
- **Maintainability.** Replaces hand-written "lift every draft up" code.
- **Performance.** Faster re-show (no remount); costs memory; hidden updates
  are deprioritised.

**React 18 equivalent.** Lift state up, or hide with CSS and pause effects
yourself by passing an `active` prop that effects depend on:

```tsx
import { useEffect, useLayoutEffect, useRef, useState } from "react";

declare function saveDraft(text: string): Promise<void>; // the app's own save call

function NotesPanel({ active }: { active: boolean }) {
  const [draft, setDraft] = useState("");
  const draftRef = useRef(draft);
  useLayoutEffect(() => {
    draftRef.current = draft; // "latest ref": newest value, interval not restarted
  });
  useEffect(() => {
    if (!active) return; // no polling while hidden
    const id = window.setInterval(() => void saveDraft(draftRef.current), 5000);
    return () => window.clearInterval(id);
  }, [active]);
  return <textarea value={draft} onChange={(e) => setDraft(e.target.value)} />;
}

// <div hidden={tab !== "notes"}><NotesPanel active={tab === "notes"} /></div>
```

---

## 6. Portals (`createPortal`)

```tsx
import { createPortal } from "react-dom";

export function Toast({ message }: { message: string }) {
  return createPortal(
    <div role="status" className="fixed bottom-4 end-4">{message}</div>,
    document.body,
  );
}
```

- **How it works.** `createPortal(children, domNode, key?)` renders `children`
  into another DOM node. "A portal only changes the physical placement of the
  DOM node. In every other way, the JSX you render into a portal acts as a child
  node of the React component that renders it", so context works. "Events from
  portals propagate according to the React tree rather than the DOM tree"
  — a click inside a portalled modal bubbles to a React `onClick` on an
  ancestor of the component that rendered it. "Passing a different node during
  an update recreates the portal content"
  ([react.dev, createPortal](https://react.dev/reference/react-dom/createPortal)).
- **Use** to escape `overflow: hidden`, `z-index` stacking contexts and
  transformed ancestors: modals, drawers, popovers, toasts, tooltips.
- **Avoid** for normal in-flow content; avoid portals into nodes that may not
  exist yet (server rendering has no `document`; SATURN is client-only, so
  `document.body` is safe).
- **Rendering.** State lives with the React parent; unmounting the parent
  removes the portal content. A portal does **not** by itself hide or keep
  anything: combine with conditional mounting (`open ? createPortal(…) : null`)
  as SATURN does.
- **A11y.** react.dev: "you may need to manage keyboard focus so that the user
  can move the focus in and out of the portal in a natural way. Follow the
  WAI-ARIA Modal Authoring Practices." A portal at the end of `<body>` is also
  last in DOM/Tab order, so focus must be moved into it on open and returned on
  close ([APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/):
  focus moves inside on open; Tab stays inside; Escape closes; focus returns
  to the invoker). Make the background `inert` (§5.5).
- **Event surprise.** Because events follow the React tree, a modal opened from
  inside a clickable table row (`<tr onClick={…}>`) will trigger the row's
  handler on every click inside the modal. Fix: render the modal outside the
  row component, or `stopPropagation` at the portal root.
- **Maintainability / performance.** Isolated overlay code / no cost of its own.

---

## 7. Comparison tables

### 7.1 Selection techniques

| Technique | Best for | Main risk | State effect | Readability at 2 branches / 5 branches |
|---|---|---|---|---|
| `if`/`else` + variable | 3+ branches, complex prep | Verbose | Depends on element types per branch | OK / Good |
| Ternary | 2 branches, inline | Nesting | Same type keeps, different type resets | Good / Poor |
| `&&` | 1 branch with boolean left side | `0`/`NaN` leak | Sibling positions stable | Good / n.a. |
| `switch` / lookup map | Finite statuses | Map inside component | Different views reset | OK / Excellent |
| Early return | Loading/error/empty/guard | Return before hooks | Main tree unmounts in non-happy states | Excellent / Excellent |
| Guard component | Permission, auth, flags | Mistaken for security | Children never mount | Excellent |
| Composition / slots | Moving conditions to callers | Over-slotting | Neutral | Excellent |
| Render props | Generic owner, caller markup | Callback nesting | Neutral | Good |
| HOC | Wrapping third-party components | Type/props collisions, created in render | +1 layer | Fair |
| Custom hook | Reusable conditions | UI hidden in hooks | Per-call state | Excellent |
| Dynamic / registry | Widgets, plug-ins | Unknown types, `lazy` in render | Type swap resets | Good |
| Config/schema/server-driven | Many similar screens | Unvalidated payloads | Type swap resets | Good if typed |

### 7.2 Visibility techniques

| Technique | Layout space | In DOM | React state | Effects run | Focusable | In a11y tree | Find-in-page | Works in React 18 |
|---|---|---|---|---|---|---|---|---|
| Not rendered / unmounted | No | No | Gone | No | No | No | No | Yes |
| `hidden` attribute | No | Yes | Kept | **Yes** | No | No | No | Yes |
| `hidden="until-found"` | Yes (MDN: typically `content-visibility: hidden`) | Yes | Kept | Yes | No until revealed | (unverified) | **Yes**, then revealed | **No via JSX; ref only** (§5.2) |
| `display:none` | No | Yes | Kept | **Yes** | No | No | No | Yes |
| `visibility:hidden` | **Yes** | Yes | Kept | Yes | No | No | (unverified) | Yes |
| `opacity:0` only | Yes | Yes | Kept | Yes | **Yes (bug)** | **Yes (bug)** | (unverified) | Yes |
| `inert` | Yes (visible) | Yes | Kept | Yes | No | No | No | Via ref / string |
| `content-visibility:auto` | Placeholder size | Yes | Kept | Yes | **Yes** | **Yes** | **Yes** | Yes (CSS) |
| `<Activity mode="hidden">` | No (`display:none`) | Yes | Kept | **No (cleaned up)** | No | No | No | **No (React 19.2+)** |

### 7.3 State-preservation strategies when hiding

| Strategy | Keeps | Cost | When |
|---|---|---|---|
| Lift state to parent | Only what you lift | Props plumbing | Small, well-defined state (a draft string) |
| URL search params | Filters, tab, page | URL design | Shareable, back-button-friendly state (SATURN `OrdersPage` filters) |
| `localStorage` / server draft | Survives reload | Serialisation, privacy | Long drafts; **never** passwords or tokens |
| CSS hide | Everything incl. effects | Effects keep running, memory | React 18, small subtrees |
| `<Activity>` | Everything, effects paused | Memory | React 19.2+ |

---

## 8. In SATURN

Files read for this section (all under `saturn/apps/web/src/`):
`layout/ProtectedRoute.tsx`, `layout/AppShell.tsx`, `layout/Sidebar.tsx`,
`layout/nav-model.ts`, `layout/OfflineBanner.tsx`, `layout/CommandPalette.tsx`,
`components/ui/Modal.tsx`, `components/ui/Drawer.tsx`,
`components/ui/useDialog.ts`, `components/ui/DataTable.tsx`,
`components/ui/EmptyState.tsx`, `components/ui/ErrorState.tsx`,
`components/ui/Tabs.tsx`, `pages/orders/OrdersPage.tsx`,
`pages/dashboard/DashboardPage.tsx`, `pages/users/UsersPage.tsx`,
`pages/users/EditMemberModal.tsx`.

### 8.1 Patterns actually used

| Pattern | Where | Verdict |
|---|---|---|
| **Ternary with `null`** as the house style | Everywhere: a grep found about 250 `) : null` and about 300 `: null}` in `.tsx` files, and only **3** JSX `&& (` / `&& <` uses (`pages/users/UsersPage.tsx:318`, `pages/tracking/TrackPage.tsx:170`, `:188`) | Good. It makes the `0` pitfall nearly impossible. The 3 `&&` uses have object/`string \| null` left sides, so they cannot leak a number. |
| **Early return state ladder** | `components/ui/DataTable.tsx`: `isLoading` → skeleton (`role="status" aria-busy`), `isError` → `ErrorState` with retry, `rows.length === 0` → `EmptyState`, else table | Good (§4.5). One place defines the four list states for every list page. |
| **Guard component with redirect** | `layout/ProtectedRoute.tsx`: loading splash (`role="status"`) → `<Navigate to="/login" replace />` when `session === null` → children | Good. |
| **Guard inside the shell** | `layout/AppShell.tsx` `Guarded()`: platform admin redirected to `/platform`; members get an `EmptyState` "no access" when `requiredPermissionFor(pathname)` is missing; else `<Outlet/>` | Good, and the comment states correctly that "the API refuses the data either way". The forbidden view uses `EmptyState` (`role="status"`); consider a dedicated `ForbiddenState` with a heading and a link home (doc 04). |
| **Configuration-driven nav** | `layout/nav-model.ts`: `NAV_SECTIONS` (config) → `visibleNavSections()` (pure filter by `permission`, drops empty sections) → `layout/Sidebar.tsx` and `layout/CommandPalette.tsx` | Good (§4.12). Same config also drives page guards (`requiredPermissionFor`) and breadcrumbs, so one source of truth. Tested in `lib/nav-visibility.test.ts`. |
| **Lookup map** | `layout/Sidebar.tsx` `ICONS: Record<NavIconKey, ReactNode>` at module scope | Good (exhaustive by type). |
| **Permission booleans + ternary** | `pages/dashboard/DashboardPage.tsx`: `canCreateOrder`, `canSetup`, `canReadOrders`, `canReadReports` → `{canSetup ? <SetupChecklist /> : null}` etc. | Fine; a `usePermission()` hook (§4.10) would remove the four repeated `session?.user.permissions?.includes(...) ?? false` lines. |
| **Conditional mount + portal** for overlays | `components/ui/Modal.tsx`, `Drawer.tsx`: `useDialog(...)` then `if (!open) return null; return createPortal(…, document.body)` | Good base: focus to close button, Tab wrap, Esc, scroll lock, focus return (`useDialog.ts`). See 8.3 for the state consequence. |
| **Responsive CSS hiding** | `layout/Sidebar.tsx`: `mobileOpen ? "fixed … flex" : "hidden"` plus `md:flex` | Good: on phones the closed sidebar is `display:none`, so its links are not focusable. |
| **Section collapse by unmount** | `layout/Sidebar.tsx`: `{open ? <ul id={listId}>…</ul> : null}` with `aria-expanded` and `aria-controls={listId}` on the toggle | Works; see 8.7. |
| **`key` to replay animation** | `layout/AppShell.tsx`: `<div key={location.pathname} className="animate-fade-up"><Guarded /></div>` | Deliberate remount on every path change; see 8.6. |
| **`ErrorBoundary resetKey`** | `layout/AppShell.tsx` around `SyncFab` (`resetKey={location.pathname}`) | Good: a crash in the FAB recovers on navigation. |
| **URL state for filters** | `pages/orders/OrdersPage.tsx`: `range`, `stage`, `status`, `q`, `channel` in search params | Good: filters survive remounts and back navigation (§7.3). |

### 8.2 Permission-filtered navigation is UI gating, and it is backed

`visibleNavSections()` hides menu items the person lacks; `Guarded()` shows "no
access" for direct URLs; and the server enforces RBAC per route and RLS
(`app_perm_orgs()`; RESEARCH_PLAN §1). That is the correct layering: the
sidebar filter is convenience, not security (doc 04).

### 8.3 Problem: modals that stay mounted keep stale form state (and a password)

`Modal` returns `null` when closed, but that only unmounts the **modal's
children markup**. The *component that owns the form state* is the caller, and
in `pages/users/UsersPage.tsx` the three modals use three different lifecycles:

| Modal | How it is rendered | What happens to its state |
|---|---|---|
| `AddMemberModal` (`UsersPage.tsx:313`, defined at `:385`) | Always mounted: `<AddMemberModal open={adding} …/>` | `values` (email, name, role, **password**), `touched` and `serverError` live in `AddMemberModal`, which never unmounts. They are cleared only in the mutation's `onSuccess`. **Cancel, then reopen → the previous email, password and error message are still there.** |
| `LocationsModal` (`:318`, defined at `:532`) | Conditionally mounted: `{placing && <LocationsModal member={placing} …/>}` | Fresh state on every open (`useState(() => new Set(member.locationIds))`). Correct. |
| `EditMemberModal` (`:321`, `pages/users/EditMemberModal.tsx`) | Always mounted: `member={editing}`, `open={member !== null}` | Resets fields in `useEffect(…, [member])`. That effect also runs on **close** (`member` becomes `null`) and sets the fields to `""`. So the first render after reopening shows **empty** fields, then the effect fills them in a second render: the "stale render" react.dev warns about (§3.2). `EditMemberModal` is also used by `pages/platform/PlatformStorePage.tsx:562` (super admin), with the same behaviour. |

**Recommended fixes** (Phase B, need approval; no code changed here).
JSX fragments from inside `UsersPage`'s `return` (`…` stands for the existing
props):

```tsx
// UsersPage.tsx — mount only while open: fresh state, nothing kept in memory.
{adding ? (
  <AddMemberModal open onClose={() => setAdding(false)} roles={ROLES.filter((role) => assignable.includes(role))} />
) : null}

// Or keep it mounted but reset by key when it opens:
const [addKey, setAddKey] = useState(0);
// on open: setAddKey((k) => k + 1); setAdding(true);
<AddMemberModal key={addKey} open={adding} … />

// EditMemberModal: drop the reset effect and key by the record.
{editing ? (
  <EditMemberModal key={editing.id} member={editing} … />
) : null}
// and inside: useState(member.fullName ?? "") / useState(member.email) as initial values.
```

Trade-off: mounting only while open removes any close animation (there is none
today). If a close animation is added later (doc 06), use the `key` variant.

A team-wide rule worth adopting: **a modal that contains a form is mounted only
while open, or keyed by the record it edits.** Document it next to `Modal.tsx`.

### 8.4 Problem: live regions that mount together with their message

`layout/OfflineBanner.tsx` returns `null` while online and renders
`<div role="status">` only when offline. MDN: "Establish the live region before
updating its content … The most reliable way to ensure that live regions are
registered is to include them in the initial markup"
([MDN, ARIA live regions](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Guides/Live_regions)).
A `role="status"` inserted with its text may not be announced, so a screen
reader user may not learn the connection dropped. (`role="alert"` is the
exception: MDN says it is announced in most cases even when injected, which
covers `ErrorState`.) The same applies to `EmptyState` (`role="status"`) and
the `DataTable` loading wrapper, which mount with their content; for those the
miss is less harmful because the content is also the page.

**Fix:** keep an always-mounted status region and change only its content.
The `sticky` classes move to the always-mounted wrapper: `position: sticky`
only sticks within the parent's box, so a sticky child inside a wrapper only
as tall as itself would not stick. While online the wrapper is empty and has zero
height.

```tsx
import { useT } from "../lib/i18n";
import { useOnlineStatus } from "../lib/useOnlineStatus"; // §4.10, new file

export function OfflineBanner() {
  const t = useT();
  const online = useOnlineStatus();
  return (
    <div role="status" aria-live="polite" className="sticky top-0 z-50">
      {online ? null : (
        <div className="bg-warning px-4 py-2 text-center text-body2 font-semibold text-ink-900">
          {t("offline.banner")}
        </div>
      )}
    </div>
  );
}
```

(Alternative: a separate always-mounted `sr-only` live region that receives
the same text, leaving the visible banner as it is.)

(MDN suggests the redundant `aria-live="polite"` on `role="status"` for
compatibility.) A second, smaller issue: `OrdersPage.tsx` wraps the
"showing N of M" line in `role="status"`, so every infinite-scroll page load
is announced. Consider announcing only when filters change (doc 10).

### 8.5 Problem: a query that runs although its UI is gated

`pages/dashboard/DashboardPage.tsx` always runs
`useQuery({ queryKey: ["exceptions", "open"], … })` and always renders
`<AttentionPanel/>`, while the other order panels are gated by
`canReadOrders`. Exceptions are listed under `orders:read` in the nav
(`/exceptions`). For a person without `orders:read` the request is refused and
the panel shows an error: the API route `GET /v1/exceptions` is declared with
`preHandler: requirePermission(requestAuth, "orders:read")`
(`apps/api/src/contexts/sales/orders/exception-routes.ts`, lines 33–34). The
"Go to orders" button is also shown to everyone.

**Fix:** `enabled: canReadOrders` on the query, and render `AttentionPanel`,
`DashboardKpis`' queue part and the "Go to orders" button under the same
condition — or wrap them in a `<Can permission="orders:read">` guard so the
hooks never run (§4.6).

### 8.6 Note: `key={location.pathname}` remounts every page

`AppShell` keys the page wrapper by `location.pathname` to replay
`animate-fade-up`. Consequences, all following from §3.3:

- Every path change unmounts and remounts the whole page: local state, scroll
  inside panels and open modals are discarded. Going from `/orders/1` to
  `/orders/2` gives a clean page (usually desired).
- Search-param changes (`/orders?stage=…`) do **not** change the key, so
  filtering keeps page state. Good.
- Since page data comes from TanStack Query's cache, remounting is cheap for
  data; it is not free for big component trees.

Keep it, but know it is a deliberate reset. If a future screen must keep state
across sibling paths (e.g. a master-detail split view), key by the *section*
instead (`/orders`), or lift the state into the URL.

### 8.7 Smaller issues

1. **`aria-controls` pointing to nothing.** In `layout/Sidebar.tsx` the
   collapsed section's `<ul id={listId}>` is unmounted, so the toggle's
   `aria-controls={listId}` references a missing id. Either always render the
   `<ul>` and use `hidden={!open}` (state is trivial, so hiding costs nothing),
   or omit `aria-controls` while closed.
2. **Collapsed rail labels.** In icon-only mode the `NavLink` text is not
   rendered (`{collapsed ? null : <span>…</span>}`); the only name is the
   `title` attribute. Render the label as `sr-only` text instead of `null` so
   every link has a reliable accessible name (doc 10).
3. **Mobile sidebar is a drawer without drawer behaviour.** When `mobileOpen`
   the sidebar is a fixed overlay with a scrim button, but it has no Esc, no
   focus move, and the page behind is not `inert`. Reuse `useDialog`, or make
   `<main>` inert while it is open (§5.5).
4. **`Tabs` unmounts inactive panels and is not keyboard-switchable.**
   `components/ui/Tabs.tsx` renders only the active panel as `children`
   (inactive panels are unmounted, so their state resets: fine for read-only
   panels, not for drafts). Inactive tabs get `tabIndex={-1}` but there is no
   arrow-key handler, so keyboard users cannot reach them; the tabs also lack
   `aria-controls` / `id` links to the panel. Add Left/Right (RTL-aware)
   handling per the APG Tabs pattern (doc 10), and if a panel needs to keep
   state, render all panels with `hidden` (§5.2) or lift the state.
5. **`CommandPalette` is not portalled and does not use `useDialog`.** It is a
   `fixed` overlay rendered inside the shell (`layout/CommandPalette.tsx`),
   resets its query in an effect on open, and has no focus return or Tab
   containment. Note that the palette owns both `open` and the global
   Cmd/Ctrl+K listener (`CommandPalette.tsx`, lines 34–43), so "mount only
   while open" needs a split: an always-mounted shell that keeps `open` and
   the keyboard listener, and an inner `CommandPaletteBody` rendered only
   while open (inside `Modal`'s portal + `useDialog`). The body's
   `query`/`active` state then starts fresh on every open with no reset effect.
6. **Background not inert under modals.** `Modal`/`Drawer` trap Tab in a
   keydown handler; screen-reader virtual cursors can still move into the page
   behind. `aria-modal="true"` helps where supported; setting `inert` on the
   app root while a dialog is open is the robust addition (doc 06).
7. **No lint guard for `&&` leaks.** The convention is good but unenforced.
   Adding `eslint-plugin-react` with `react/jsx-no-leaked-render`
   (`validStrategies: ["ternary"]`) would lock it in. This adds a dev
   dependency, so it needs the owner's approval (RESEARCH_PLAN decision 2).

### 8.8 Summary of recommendations for Phase B

| # | Change | Files | Effort |
|---|---|---|---|
| R1 | Mount form modals only while open, or key by record id; remove reset-effects | `pages/users/UsersPage.tsx`, `pages/users/EditMemberModal.tsx` and both its callers (`UsersPage.tsx`, `pages/platform/PlatformStorePage.tsx`), other `*Modal` callers (audit all) | S |
| R2 | Always-mounted live region for offline status | `layout/OfflineBanner.tsx` | XS |
| R3 | Gate the exceptions query and orders-only UI on the dashboard | `pages/dashboard/DashboardPage.tsx` | XS |
| R4 | `usePermission()` / `<Can>` helpers | new `lib/auth/permissions.ts(x)` | S |
| R5 | Sidebar: `hidden` for collapsed lists, `sr-only` labels, mobile drawer behaviour | `layout/Sidebar.tsx`, `layout/AppShell.tsx` | S |
| R6 | Tabs: keyboard support, ids, optional keep-alive panels | `components/ui/Tabs.tsx` | S |
| R7 | Command palette: split into always-mounted shell (`open` + Cmd/Ctrl+K listener) and a body mounted only while open, through `Modal`/`useDialog` | `layout/CommandPalette.tsx` | S |
| R8 | `inert` on app root while an overlay is open (ref-based, React 18) | `components/ui/useDialog.ts` | S |
| R9 | `react/jsx-no-leaked-render` lint rule (new dev dependency) | `eslint.config.mjs` | XS, needs approval |
| R10 | When React is upgraded to 19.2+: evaluate `<Activity>` for tabs and side panels | — | later |

---

## 9. Pitfalls checklist

- [ ] **Number on the left of `&&`** (`count &&`, `list.length &&`, `NaN`). Use `> 0` or a ternary.
- [ ] **Early return before a hook.** All hooks first, then returns.
- [ ] **Component or HOC defined inside a component**, or a lookup map of inline components built during render → state resets every render.
- [ ] **Same component in both ternary branches** shares state unexpectedly → add `key`s.
- [ ] **Resetting state in `useEffect` when a prop changes** → use `key` (stale first render otherwise).
- [ ] **Unstable keys** (`Math.random()`, index in reorderable lists).
- [ ] **Hiding with `opacity: 0` or off-screen positioning only** → still focusable and announced. Use `hidden`/`display:none`/`visibility:hidden`/`inert`.
- [ ] **`hidden` attribute plus a `display` utility** (`hidden` + `className="flex"`) → still visible (Tailwind preflight specificity).
- [ ] **`aria-hidden="true"` on or around focusable content** → use `inert`.
- [ ] **CSS-hidden panels with live effects** (polling, sockets, video) → pause on hide (`active` prop) or unmount.
- [ ] **Live region mounted together with its message** → keep the region mounted; change its text.
- [ ] **Focus lost when the focused element unmounts** → move focus deliberately.
- [ ] **Portal events bubbling to React ancestors** (row click handlers firing from a modal).
- [ ] **UI gating treated as authorization** → the server must enforce (doc 04).
- [ ] **Gated UI whose data hook still runs** → gate the hook (`enabled`) or the component.
- [ ] **Using React 19 APIs in React 18** (`<Activity>`, boolean `inert` prop). Label and guard them.

---

## 10. Sources

All fetched for this document on 2026-12-12 unless marked.

**React (official)**

- Conditional Rendering — https://react.dev/learn/conditional-rendering
- Preserving and Resetting State — https://react.dev/learn/preserving-and-resetting-state
- You Might Not Need an Effect — https://react.dev/learn/you-might-not-need-an-effect
- `createPortal` — https://react.dev/reference/react-dom/createPortal
- `<Activity>` — https://react.dev/reference/react/Activity
- React 19.2 release post (Activity) — https://react.dev/blog/2025/10/01/react-19-2
- `cloneElement` (Alternatives: render props, context, custom hooks) — https://react.dev/reference/react/cloneElement
- `useSyncExternalStore` (`useOnlineStatus` example) — https://react.dev/reference/react/useSyncExternalStore

**MDN (web platform)**

- `hidden` global attribute — https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/hidden
- `inert` global attribute — https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/inert
- `display` — https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/display
- `visibility` — https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/visibility
- `content-visibility` — https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/content-visibility
- `aria-hidden` — https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Attributes/aria-hidden
- ARIA live regions — https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Guides/Live_regions

**W3C WAI**

- APG Dialog (Modal) Pattern — https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/
- APG Hiding Semantics with the presentation Role — https://www.w3.org/WAI/ARIA/apg/practices/hiding-semantics/ (fetched; it covers `role="presentation"` and says little about visibility, so it is not quoted above)

**Tooling and third-party (secondary)**

- eslint-plugin-react `jsx-no-leaked-render` — https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/jsx-no-leaked-render.md
- WordPress `@wordpress/react-inert-value` docs (React 18 vs 19 `inert`) — https://developer.wordpress.org/block-editor/reference-guides/packages/packages-react-inert-value/
- Tailwind CSS 3.4.19 preflight (read locally): `saturn/node_modules/.pnpm/tailwindcss@3.4.19_*/node_modules/tailwindcss/src/css/preflight.css`

**Unverified in this document** (marked inline): browser focus fix-up to `<body>`
after the focused node is removed; TanStack Query `isLoading` /
`keepPreviousData` details; `hidden="until-found"` browser support and whether
React 19 passes it through natively; find-in-page behaviour for
`visibility:hidden` and `opacity:0`.

**Verified locally** (code read, not web sources): React 18.3.1 writes
`hidden` as a boolean (`hidden=""`); `@types/react` 18.3 types `hidden` as
`boolean` and has no `inert`; Tailwind 3.4.19 preflight `[hidden]` rule;
`GET /v1/exceptions` requires `orders:read`
(`apps/api/src/contexts/sales/orders/exception-routes.ts`).
