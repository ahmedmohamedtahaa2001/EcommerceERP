# 10. Accessibility and Rendering Performance

Status: research, Batch 5. No application code was changed to write this document.
Related docs: [01, composition and headless components](01-UI-ARCHITECTURE-FUNDAMENTALS.md), [02, hide versus unmount and `inert`](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md), [03, state location and re-render cost](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md), [04, permission-gated controls and accessible names](04-ROLE-BASED-UI-AND-PERMISSIONS.md), [05, route-level code splitting](05-ROUTING-AND-NAVIGATION-ARCHITECTURE.md), [06, focus trap and restore for overlays](06-MODALS-DRAWERS-AND-OVERLAY-MANAGEMENT.md), [07, accessible errors on forms](07-FORMS-AND-INTERACTION-STATES.md), [08, contrast tokens, touch targets and reduced motion](08-RESPONSIVE-AND-ADAPTIVE-UI.md), [09, widget registries and the cost of many widgets](09-DYNAMIC-AND-SERVER-DRIVEN-UI.md).

Glossary terms follow [RESEARCH_PLAN.md §4](RESEARCH_PLAN.md).

**Verification legend.** **[verified]** means read in a fetched official page, in SATURN source, or in a build output during this batch. **[computed]** means calculated in this batch from SATURN's colour tokens with a script. **[unverified]** means general knowledge or a claim this batch did not check.

Fetched official pages in this batch: the WCAG 2.2 Quick Reference, the MDN container queries guide (doc 08), react.dev `useTransition`, and react.dev `memo`. Other official pages cited here were not fetched.

---

## Contents

Part A, accessibility

1. Mental model: the accessibility tree is the real UI
2. Semantic HTML first
3. ARIA: when it helps and when it harms
4. Keyboard operation
5. Focus: visible, managed, restored
6. Screen readers: names, roles, states
7. Live regions and announcing changes
8. Announcing errors
9. Contrast (WCAG 2.2 AA ratios, computed on SATURN's palette)
10. Testing accessibility in practice

Part B, rendering performance

11. Mental model: render, reconcile, commit
12. Reconciliation and keys
13. Re-renders: what causes them and what does not
14. `memo`, `useMemo` and `useCallback`: when they pay back
15. React Compiler status
16. Colocation and Context cost
17. Code splitting, `lazy` and `Suspense`
18. Virtualization
19. Concurrent updates: `useTransition` and `useDeferredValue`
20. Comparison tables

Part C, SATURN and close

21. In SATURN: Table, DataTable, Tabs, OrdersTable, and the bundle
22. Pitfalls checklist
23. Sources and verification
24. Type-check record and open questions

---

# Part A. Accessibility

## 1. Mental model: the accessibility tree is the real UI

Browsers build an **accessibility tree** from the DOM. Screen readers, voice control and switch devices read that tree, not the pixels. Each node has a role (button, link, table), a name (what it is called), states (expanded, checked, invalid) and relationships (labelled by, controls).

```mermaid
flowchart LR
  DOM[DOM: elements and attributes] --> AT[Accessibility tree: roles, names, states]
  AT --> SR[Screen reader speech and braille]
  AT --> VC[Voice control: "click Save"]
  AT --> SW[Switch and keyboard navigation]
  CSS[CSS: colour, size, visibility] -->|affects| VIS[Visible pixels]
  VIS -.->|sighted users only| SR
```

Three consequences:

1. A `div` with a click handler and an icon has no role, no name and no keyboard support. It looks like a button and is not one.
2. Visual state must be exposed as ARIA state too. A selected tab that is only blue is invisible to a screen reader.
3. Hiding something with `display: none` or `hidden` removes it from the tree. Hiding it with `opacity: 0` or colour does not.

The first rule of accessibility in React is: **use the right HTML element**. ARIA is the fallback.

---

## 2. Semantic HTML first

Native elements come with role, name rules, keyboard behaviour and focus for free.

| Need | Use | Not |
|---|---|---|
| Navigate to a URL | `<a href>` (or a router `Link`) | `<div onClick={navigate}>` |
| Trigger an action | `<button type="button">` | `<span onClick>` |
| Section of a page | `<section aria-labelledby>`, `<main>`, `<nav>` | Divs with classes |
| List of items | `<ul>` or `<ol>` with `<li>` | Divs in a column |
| Data table | `<table>` with `<th scope>` and `<caption>` or `aria-label` | Grid of divs |
| Form control | `<input>` with `<label>` | Placeholder as label |
| Dialog | `<dialog>` with `showModal()` | A `div` with `role="dialog"` and no focus logic |

A useful test: can you operate the control with the keyboard alone, and does a screen reader announce its name and role without extra attributes? If not, use the element that does.

Heading order matters. Screen-reader users jump between headings. Use one `h1` per page and do not skip levels for visual size; style the heading instead.

Language: the `lang` attribute on `<html>` must match the content. For Arabic pages, `dir="rtl"` belongs there too. SATURN sets direction per locale (see [08](08-RESPONSIVE-AND-ADAPTIVE-UI.md) §14); the check that `lang` follows the locale was not performed in this batch [open question].

---

## 3. ARIA: when it helps and when it harms

ARIA (Accessible Rich Internet Applications) adds roles, states and properties that HTML lacks. The first rule of ARIA, from the WAI-ARIA authoring guidance [unverified: from general knowledge; not fetched], is: **do not use ARIA if a native element does the job**. A `<button role="tab">` changes the role but not the behaviour the role requires.

Common, correct uses:

| Attribute | Meaning | Example |
|---|---|---|
| `aria-label` | Name when there is no visible text | Icon-only button: `aria-label="Open menu"` |
| `aria-labelledby` | Name from another element | Dialog labelled by its heading |
| `aria-describedby` | Extra description | Input described by its hint and error |
| `aria-expanded` | Disclosure open or closed | Sidebar section button |
| `aria-controls` | Which element is controlled | Button pointing at the list it shows |
| `aria-pressed` | Toggle button on or off | Compact-rows toggle |
| `aria-selected` | Tab selected | Tabs |
| `aria-current="page"` | The current page in a nav | Active sidebar link |
| `aria-invalid` | Field has an error | Input after failed validation |
| `aria-sort` | Column sort direction | Sortable table header |
| `aria-busy` | Region is updating | Table while loading |
| `aria-hidden="true"` | Decorative, remove from the tree | Decorative SVG next to text |

Harmful uses to avoid:

- `aria-hidden="true"` on focusable content. The element is still tabbable but invisible to assistive tech. Remove it from focus order too (`inert`, or do not render it).
- `role="button"` on a `div` without `tabIndex`, Enter and Space handling, and a pressed state.
- `aria-label` that overrides good visible text, so speech and visible text disagree (WCAG 2.5.3 Label in Name [unverified in this batch]).
- Redundant roles on native elements (`<button role="button">`). It adds noise.

ARIA and React: `aria-*` attributes are passed through as written. Boolean ARIA values are strings in HTML: `aria-expanded={open}` renders `"true"` or `"false"`, which is correct; do not write `aria-hidden` as a bare attribute meaning true.

---

## 4. Keyboard operation

Every function reachable by mouse must be reachable by keyboard. The minimum:

- **Tab / Shift+Tab** moves between interactive elements in DOM order. Keep DOM order equal to visual order (see [08](08-RESPONSIVE-AND-ADAPTIVE-UI.md) on reading order).
- **Enter** activates links and buttons.
- **Space** activates buttons (and toggles checkboxes).
- **Arrow keys** move within composite widgets (tabs, menus, listboxes, grids). One tab stop for the whole widget, arrows inside it. This is the **roving tabindex** pattern.
- **Escape** closes overlays and cancels edits.

The WAI-ARIA Authoring Practices tabs pattern is in doc [01](01-UI-ARCHITECTURE-FUNDAMENTALS.md) (source register). SATURN's `Tabs.tsx` implements arrow keys, Home and End, and swaps arrows in RTL (verified; §21).

Roving tabindex in one sentence: exactly one item in the group has `tabIndex={0}` (the current one), the others `tabIndex={-1}`, and arrows move focus and update the `tabIndex`.

Keyboard traps are a failure unless intentional. A dialog traps focus on purpose (doc [06](06-MODALS-DRAWERS-AND-OVERLAY-MANAGEMENT.md)); a table cell that captures Tab does not.

---

## 5. Focus: visible, managed, restored

Three separate duties:

**5.1 Visible focus.** WCAG 2.4.7 Focus Visible requires a visible focus indicator (the criterion's text was not fetched in this batch because the quick reference was cut off before 2.4.x [verified: cut off]). Use `:focus-visible` so mouse clicks do not always show a ring, but keyboard focus does. SATURN uses `focus-visible:outline-2 focus-visible:outline-primary` on order rows and links (verified in `OrdersTable.tsx`).

The 2.2 criterion 2.4.11 Focus Not Obscured (Minimum) asks that a focused element is not entirely hidden by other content such as a sticky header or a floating button. SATURN's sync floating button and sticky top bar are candidates to check (open question).

**5.2 Managed focus.** When content changes, focus must go somewhere sensible:

- Opening a dialog: focus moves inside it (first field or the dialog itself).
- Closing a dialog: focus returns to the element that opened it.
- Deleting the focused item: focus moves to the next item, or to the container, not to `document.body`.
- Route change: focus moves to the new page heading or the main region, so a screen reader announces the new page.

**5.3 Restored focus.** Remember the trigger before opening and restore it on close. Doc [06](06-MODALS-DRAWERS-AND-OVERLAY-MANAGEMENT.md) gives the full pattern.

A focus helper in React, with the cleanup and a guard for nodes that may have been removed:

```tsx
import { useEffect, useRef } from "react";

/**
 * Moves focus to `target` when `active` becomes true, and returns focus to the
 * element that had focus before, when `active` becomes false.
 */
export function useFocusOnOpen(active: boolean) {
  const target = useRef<HTMLElement | null>(null);
  const previous = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!active) return;
    previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    target.current?.focus();
    return () => {
      // The element may have been removed while open; check it is still connected.
      if (previous.current?.isConnected) previous.current.focus();
    };
  }, [active]);

  return target;
}
```

Notes: the effect runs after paint, so a dialog that mounts with the effect may flash. For a dialog, the `<dialog>` element with `showModal()` handles focus and inert background natively (doc [06](06-MODALS-DRAWERS-AND-OVERLAY-MANAGEMENT.md)). The helper is for custom surfaces that cannot use `<dialog>`.

---

## 6. Screen readers: names, roles, states

A screen reader announces a control as "name, role, state, value, description." For each interactive element, check:

- **Name.** From visible text, `aria-label`, or `aria-labelledby`. Icon-only buttons need a name. Links with the same text ("More", "Details") need context: name them by the row (`aria-label="Details for order 1234"`).
- **Role.** Native where possible.
- **State.** `aria-expanded`, `aria-checked`, `aria-selected`, `aria-pressed`, `aria-invalid`, `disabled`.
- **Description.** Hints and errors through `aria-describedby`.

Tables are read as tables only if they are `<table>` with headers. A table of `div`s is a list of text. For a data table:

- `<th scope="col">` on column headers (verified in SATURN's `TH`, §21).
- `<caption>` or `aria-label` on the table (verified: `aria-label` through `ariaLabel`).
- Sorting exposed with `aria-sort` on the sorted header (verified in `DataTable.tsx`).
- Row selection checkboxes labelled per row (verified in `OrdersTable.tsx`).

A few details about screen readers in general, from common practice [unverified: not fetched; treat as guidance]:

- Screen readers announce changes only when told to (live regions, §7) or when focus moves.
- Virtual cursor modes (browse mode) read the whole page; focus mode reads only the focused control. Both must make sense.
- Hidden text (`display: none`) is skipped; text hidden with `sr-only` (visually hidden) is read. Use `sr-only` for extra context that sighted users get another way.

---

## 7. Live regions and announcing changes

A live region is an element that screen readers announce when its content changes, without moving focus. The MDN guide on live regions, cited in doc [02](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md), describes the mechanism.

| Attribute | Behaviour | Use for |
|---|---|---|
| `role="status"` | Implicit `aria-live="polite"` and `aria-atomic="true"` | Results, counts, "saved", loading done |
| `role="alert"` | Implicit `aria-live="assertive"` and `aria-atomic="true"` | Errors that block the user |
| `aria-live="polite"` | Announce after current speech | Toasts, updates |
| `aria-live="assertive"` | Interrupt current speech | Urgent errors only |
| `aria-atomic="true"` | Read the whole region, not the changed part | Short messages |

Rules:

1. **The live region must exist before its content changes.** A `role="status"` element inserted with a message in the same render is often not announced. Keep an empty container mounted and change its text.
2. **Use `polite` by default.** `assertive` interrupts the user and should be rare.
3. **Keep messages short.** Announce "Saved" or "5 orders found", not a paragraph.
4. **Do not announce every keystroke or every poll.** A list that refreshes every 30 seconds must not announce each refresh.

SATURN's usage (verified by grep):

- `ProtectedRoute.tsx` has a `role="status"` loading element and a `role="alert"` error block.
- `OfflineBanner.tsx` uses `role="status"` on the sticky banner (verified).
- `Toast.tsx` has a `ToastProvider` with an `aria-live="polite"` region (verified).
- `ErrorState.tsx` uses `role="status"` for one element and `role="alert"` for another (verified).
- `DataTable.tsx` has a `role="status"` with `aria-busy="true"` for loading (verified).
- `EmptyState.tsx` uses `role="status"` (verified).

Whether each region is mounted before its text changes was not checked for every case in this batch (open question).

A small announcer hook, for messages that come from a mutation and are not part of a region that is already on the page:

```tsx
import { useCallback, useState } from "react";

/** Returns a message string for a visually hidden polite region, and a setter. */
export function useAnnouncer(): [message: string, announce: (text: string) => void] {
  const [message, setMessage] = useState("");
  const announce = useCallback((text: string) => {
    // Clearing first lets the same text be announced twice in a row.
    setMessage("");
    queueMicrotask(() => setMessage(text));
  }, []);
  return [message, announce];
}

export function Announcer({ message }: { message: string }): JSX.Element {
  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {message}
    </div>
  );
}
```

The region is mounted once with the component, which satisfies rule 1. The microtask clear-then-set lets a repeated message re-announce.

---

## 8. Announcing errors

A form error must be findable and announced. The pattern, from the form guidance in doc [07](07-FORMS-AND-INTERACTION-STATES.md):

1. The input gets `aria-invalid="true"` when it has an error.
2. The error text has an id and the input references it with `aria-describedby`.
3. On submit with errors, move focus to the first invalid field.
4. A summary, if shown, is a `role="alert"` or is focused and lists the errors with links to fields.

```tsx
import { useId, type ReactElement } from "react";

interface FieldProps {
  readonly label: string;
  readonly error?: string;
}

export function TextField({ label, error }: FieldProps): ReactElement {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        aria-invalid={error !== undefined ? true : undefined}
        aria-describedby={error !== undefined ? errorId : undefined}
      />
      {error !== undefined ? (
        <p id={errorId} className="text-alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
```

`useId` is a React 18 hook that produces stable ids for server and client. It exists in React 18.3, the version SATURN uses (verified in `apps/web/package.json`). The `aria-invalid` value is `true` or absent, so the attribute is not written as `"false"` on valid fields.

The error text must be a real message, not a colour change. A red border alone is not an error for a colour-blind user (WCAG 1.4.1 Use of Color [unverified: not fetched]).

---

## 9. Contrast (WCAG 2.2 AA ratios, computed on SATURN's palette)

WCAG 2.2 AA ratios, verified in the quick reference fetched for this batch:

| What | Minimum ratio | Criterion |
|---|---|---|
| Normal text | 4.5:1 | 1.4.3 Contrast (Minimum) |
| Large text (18.66 px bold, or 24 px) | 3:1 | 1.4.3 |
| Non-text: icons with meaning, control boundaries needed to identify a control, focus indicators, chart segments | 3:1 | 1.4.11 Non-text Contrast |

Large text as WCAG defines it is 18 point (24 CSS px) or 14 point bold (18.66 CSS px) [unverified against the criterion's note, which the fetched text did not reach].

Computed for SATURN's palette in `globals.css` [computed with the standard WCAG relative luminance formula, in this batch, from the hex values in the file]:

| Pair | Ratio | Text AA (4.5) | Large or non-text AA (3) |
|---|---|---|---|
| ink-900 `#1d221f` on surface `#ffffff` | 16.14 | Pass | Pass |
| ink-700 `#3f4641` on surface | 9.71 | Pass | Pass |
| ink-600 `#535a55` on surface | 7.09 | Pass | Pass |
| ink-500 `#69706b` on surface | 5.08 | Pass | Pass |
| ink-500 on page background `#f4f5f2` | 4.65 | Pass (narrowly) | Pass |
| ink-600 on page background | 6.48 | Pass | Pass |
| primary `#006b3f` on surface | 6.61 | Pass | Pass |
| alert `#c62828` on surface | 5.62 | Pass | Pass |
| white on primary `#006b3f` | 6.61 | Pass | Pass |
| white on primary-darkest `#003520` | 13.72 | Pass | Pass |
| ink-400 `#b2b8b3` on surface | 2.02 | **Fail** | **Fail** |
| ink-300 `#d4d8d2` on surface (as a border) | 1.44 | — | **Fail** if the border is needed to identify the control |

Findings:

- **Ink-400 text fails AA on white** (2.02:1). SATURN uses `text-ink-400` in 16 places across 10 files (verified by grep). The breadcrumb separator and a chevron in `DataTable.tsx` are decorative, and decorative text is exempt from contrast rules (WCAG 1.4.3 exempts incidental text [unverified: exemption wording not fetched]). Any ink-400 text that carries information fails and must be changed.
- **Ink-300 borders fail 1.4.11 when they are the only visual cue** for an input's boundary. SATURN uses `border-ink-300` 88 times (verified by grep). Inputs whose boundary is only that border fail; inputs with an additional visible affordance, or where the border is decorative, may pass. The current state of each input was not checked (open question).
- **The primary green and the alert red pass as text on white**, and so does white on the dark green. Those are good choices for the palette.
- **Ink-500 on the page background is 4.65:1**, a narrow pass. Any change to the background colour would break it.

Contrast is a property of pairs. A token that passes on one surface can fail on another, and the same check must be redone for each surface (for example a hover background, a disabled state, a selected row). Disabled controls are exempt from contrast rules [unverified: WCAG exempts inactive components; not fetched].

---

## 10. Testing accessibility in practice

No single test finds everything. A layered approach:

| Layer | Tool or method | Finds |
|---|---|---|
| Lint | `eslint-plugin-jsx-a11y` (not checked whether installed in SATURN) | Missing alt, label, role misuse |
| Unit | Testing Library queries by role and name | Controls without accessible names; wrong roles |
| Automated page scan | axe-core or a browser extension | Contrast, ARIA validity, missing names (catches about 30 to 50% of issues [unverified]) |
| Keyboard walk-through | Tab, Shift+Tab, Enter, Space, arrows, Escape on each screen | Traps, missing operation, focus order |
| Screen reader pass | VoiceOver on macOS, NVDA on Windows | Announcements, names, live regions |
| Zoom and reflow | 200% and 320 CSS px width | Overflow, overlap (WCAG 1.4.10 [verified in quick reference]) |
| Reduced motion and forced colours | OS settings | Motion, lost borders (doc [08](08-RESPONSIVE-AND-ADAPTIVE-UI.md)) |

Query by role in tests, because that is what assistive tech uses: `getByRole("button", { name: "Save" })` fails when the button has no name, which is the test you want. Checking `getByTestId` alone does not test accessibility.

---

# Part B. Rendering performance

## 11. Mental model: render, reconcile, commit

React works in phases. A **render** calls component functions and builds a tree of elements. **Reconciliation** compares the new tree with the previous one to find what changed. The **commit** writes the changes to the DOM and runs effects.

```mermaid
flowchart LR
  STATE[State or props change] --> RENDER[Render: call components]
  RENDER --> REC[Reconcile: diff element tree]
  REC --> COMMIT[Commit: update DOM]
  COMMIT --> EFFECTS[Effects, layout effects]
```

Key facts:

- **A render is not a DOM update.** Rendering a component is a function call. The DOM changes only where the output changed. A slow render with few DOM changes is cheap for the DOM and expensive for the CPU.
- **Re-rendering a parent re-renders children** unless the child is memoised or the children are passed as elements that did not change. This is the default, and it is the usual source of "why is this slow."
- **Performance problems are usually one of three:** too many components re-rendering, too much work per render (sorting, filtering, formatting in the body), or too many DOM nodes.

Measure before optimising. The React DevTools Profiler and the browser's Performance panel show what actually renders. Doc [03](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md) covers where state lives, which decides how far a re-render spreads.

---

## 12. Reconciliation and keys

Within a list, React matches children by `key`. A key tells React which element is the same element across renders. Without the right key, React reuses state from the wrong element.

```tsx
interface Row {
  readonly id: string;
  readonly name: string;
}

function Row({ row }: { row: Row }): JSX.Element {
  return <li>{row.name}</li>;
}

// Right: a stable id that moves with the item.
export function GoodList({ rows }: { rows: readonly Row[] }): JSX.Element {
  return <ul>{rows.map((row) => <Row key={row.id} row={row} />)}</ul>;
}

// Wrong when rows can reorder, insert or delete: the index is not an identity.
export function BadList({ rows }: { rows: readonly Row[] }): JSX.Element {
  return <ul>{rows.map((row, index) => <Row key={index} row={row} />)}</ul>;
}
```

Consequences of the index key when the list changes:

- A checkbox checked for row 3 stays checked when row 3 becomes a different order.
- A focused row loses focus when rows above it are removed (React reuses the DOM node for a different row).
- Expanded or edited state moves to the wrong item.

Keys are for identity, not for re-rendering. Changing a key on purpose resets a subtree's state, which is a useful trick (doc [02](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md) §reset with `key`).

Reconciliation is per element type too: changing `<div>` to `<section>` at the same position remounts the subtree. Keep wrapper types stable when the content changes.

---

## 13. Re-renders: what causes them and what does not

A component re-renders when:

1. Its own state changes (`useState`, `useReducer`).
2. Its parent re-renders and it is not memoised.
3. A context it reads changes value (`useContext`).
4. A store it subscribes to changes (`useSyncExternalStore`).

It does **not** re-render just because a prop object is new, unless it is memoised and the prop is an object. A new object every render is the common trap:

```tsx
import { memo, useState, type CSSProperties } from "react";

const MemoChild = memo(function MemoChild({ style }: { style: CSSProperties }): JSX.Element {
  return <p style={style}>child</p>;
});

export function Parent(): JSX.Element {
  const [count, setCount] = useState(0);
  // A new object on every render of Parent: a memoised child re-renders anyway.
  const style = { color: "red" };
  return (
    <>
      <button type="button" onClick={() => setCount(count + 1)}>{count}</button>
      <MemoChild style={style} />
    </>
  );
}
```

The React documentation for `memo` [verified: react.dev `memo` fetched in this batch] states the rule directly: React compares each prop with `Object.is`, and an object, array or function created inline during the parent's render is a new reference every time, so the memoised child sees a change.

---

## 14. `memo`, `useMemo` and `useCallback`: when they pay back

From the fetched `memo` page [verified]:

- `memo(Component)` skips a re-render when the parent re-renders and all props are the same (shallow `Object.is` per prop).
- It is an optimisation, not a guarantee. React may still re-render.
- Add it only where profiling shows a benefit.

`useMemo(fn, deps)` caches the result of an expensive calculation between renders. `useCallback(fn, deps)` caches a function reference, which is `useMemo(() => fn, deps)`. Both only help when the cached value is passed to something that depends on reference equality (a memoised child, an effect dependency, a memo cache).

Rules of thumb:

| Situation | Do |
|---|---|
| Expensive pure calculation on large data (sorting 10,000 rows) | `useMemo` with exact dependencies |
| Callback passed to a memoised child | `useCallback` and `memo` together |
| Callback passed to a native element (`<button onClick>`) | Nothing; it does not help |
| Cheap calculation (string formatting for 20 rows) | Nothing |
| Object passed to a memoised child | `useMemo` for the object |
| Dependencies that change every render | Fix the dependency first; memoising does nothing |

Common mistakes:

- Wrapping everything in `memo`, `useMemo` and `useCallback` by habit. It adds cost (allocations, comparisons) and code, without benefit.
- Missing dependencies. ESLint's `react-hooks/exhaustive-deps` rule catches these [unverified: rule name from general knowledge; not checked in SATURN's lint config].
- Using `useMemo` for correctness. React may discard memoised values; the code must still be correct without the cache.

SATURN's `NewOrderPage.tsx` uses `useMemo` for `validateOrderDraft(draft)` and `hasErrors` (verified in the file). That is a reasonable use: validation is pure and tied to one value.

---

## 15. React Compiler status

The React Compiler automatically applies memoisation at build time, so much hand-written `memo`/`useMemo`/`useCallback` becomes unnecessary. The react.dev `memo` page fetched in this batch says so directly: "the React Compiler automatically applies the equivalent of memo (and memoizes intermediate values), so manual memo is usually unnecessary when it is enabled" [verified, quoted in summary form].

Status in SATURN:

- `apps/web/package.json` does not list `babel-plugin-react-compiler` or any compiler package (verified by grep).
- `apps/web/vite.config.ts` was checked for a compiler plugin in this batch through the `manualChunks` config read; no compiler plugin was seen in the part of the file read [unverified for the full file].
- React version: `react` `^18.3.1` (verified). The Compiler's support for React 18 was not checked in this batch [unverified]; the React team's documentation for the compiler describes it for React 19 and compatible versions [unverified: not fetched]. Treat enabling the compiler on React 18 as a question to resolve, not a settled fact.

Practical advice for now: keep writing the manual memoisation in §14 only where it is needed, so the code stays correct if the compiler is adopted later.

---

## 16. Colocation and Context cost

**Colocation** means keeping state as close as possible to the components that use it. A state value that lives in a parent re-renders the whole subtree when it changes. A value in a child re-renders only that child.

**Context** is a way to pass values down the tree without props. Its cost: **every component that reads a context re-renders when its value changes**, even if it only reads a field that did not change. A context value that is a new object on each render re-renders all readers.

Rules:

1. Put state where it is used. Lift it only when two siblings need it.
2. Split contexts by update frequency: a context for rarely changing things (the current user, the locale), another for frequently changing things (a selection, a draft).
3. Memoise the context value (`useMemo`) when it is an object built in a provider.
4. For a store read by many components with different slices, `useSyncExternalStore` with a selector lets each reader subscribe to a part, avoiding context-wide re-renders. Doc [03](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md) compares the options.

```tsx
import { createContext, useContext, useMemo, type ReactNode } from "react";

interface Locale {
  readonly code: "en" | "ar";
  readonly dir: "ltr" | "rtl";
}

// Stable, rarely changing: safe to put high in the tree.
const LocaleContext = createContext<Locale | null>(null);

export function LocaleProvider({ code, children }: { code: Locale["code"]; children: ReactNode }) {
  // Without useMemo, every render of the provider creates a new object and
  // every consumer re-renders, even if nothing changed.
  const value = useMemo<Locale>(() => ({ code, dir: code === "ar" ? "rtl" : "ltr" }), [code]);
  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale(): Locale {
  const value = useContext(LocaleContext);
  if (value === null) throw new Error("useLocale outside LocaleProvider");
  return value;
}
```

The `null` default with a thrown error makes a missing provider visible in development instead of silently returning an undefined value.

---

## 17. Code splitting, `lazy` and `Suspense`

Code splitting sends the bundle in parts, so the first screen does not download every page. React's `lazy` loads a component's code the first time it renders, and `Suspense` shows a fallback while it loads.

```tsx
import { lazy, Suspense, type ReactElement } from "react";

const OrderDetailPage = lazy(() => import("./OrderDetailPage"));

export function OrderRoute(): ReactElement {
  return (
    <Suspense fallback={<p role="status">Loading</p>}>
      <OrderDetailPage />
    </Suspense>
  );
}
```

The `import()` must be a literal path (or a path the bundler can resolve statically); building the module path from runtime data defeats splitting and can load unexpected modules (doc [09](09-DYNAMIC-AND-SERVER-DRIVEN-UI.md) §10).

Points to check:

- **Place the boundary at a route or a heavy panel**, not on every small component. Each boundary is a loading state to design.
- **Fallbacks must be accessible**: a `role="status"` with text, not a spinner alone.
- **Errors in lazy loads** (a chunk fails to download after a deploy) need an error boundary. A stale tab after a deploy is the common case: the old chunk name no longer exists.
- **`Suspense` with `useTransition`** avoids showing the fallback again for content already on screen (§19).

Vite splits by dynamic import and can split vendor code by a `manualChunks` function. SATURN's `vite.config.ts` does this for `@tanstack` and for `react`, `react-dom`, `react-router` (verified in the file read). Everything else goes into `vendor` or the app chunk.

---

## 18. Virtualization

A virtualised list renders only the rows visible in the viewport (plus a margin), and reuses the DOM nodes as the user scrolls. It turns the cost of a list from the number of rows into the number of visible rows.

When it is worth it: lists in the thousands of rows, where rendering all of them takes noticeable time or memory. When it is not: lists under a few hundred rows, which pagination handles well and virtualization makes harder (keyboard, find-in-page, and screen-reader table semantics all become more complex).

Accessibility costs of virtualization [unverified: general knowledge, not fetched]:

- Off-screen rows are not in the DOM, so browser find (Cmd+F) and some screen-reader table navigation stop working across the whole list.
- The table needs `aria-rowcount` and `aria-rowindex` so assistive tech knows the full size.
- Keyboard focus must not be lost when its row scrolls out and is removed.

SATURN's `DataTable` and `OrdersTable` do not virtualise (grep for `virtual` in `apps/web/src` returned nothing; verified). Order lists use pagination or a row limit, which is the simpler choice for the data sizes in use (the order volume was not measured in this batch [open question]).

A minimal fixed-height windowing calculation (no library, for illustration only):

```tsx
export interface Window {
  readonly start: number;
  readonly end: number;
}

/** The index range to render for a scrollable list of fixed-height rows. */
export function visibleWindow(
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  rowCount: number,
  overscan = 5,
): Window {
  const first = Math.floor(scrollTop / rowHeight);
  const visible = Math.ceil(viewportHeight / rowHeight);
  const start = Math.max(0, first - overscan);
  const end = Math.min(rowCount, first + visible + overscan);
  return { start, end };
}
```

This function is correct for fixed row heights. Variable heights, sticky headers and keyboard focus need a real library (for example TanStack Virtual, which is in the TanStack family SATURN already uses for queries) [unverified: that the package exists and its API; not checked].

---

## 19. Concurrent updates: `useTransition` and `useDeferredValue`

Concurrent rendering lets React pause and restart work, so urgent updates (typing, clicking) can run before less urgent ones (filtering 5,000 rows). Two hooks expose this.

From the react.dev `useTransition` page, fetched in this batch [verified]:

- `const [isPending, startTransition] = useTransition()`. It takes no parameters and returns two items.
- `startTransition(action)` marks the state updates inside `action` as non-urgent. React calls the action immediately; updates after an `await` or in a `setTimeout` are not marked unless wrapped again.
- `isPending` is true until the transition's final state is shown. Use it for a dimmed view or a small indicator, not a blocking spinner.
- Transitions do not block interaction. They can be interrupted by urgent updates, and React restarts the interrupted work.
- Transitions avoid showing a Suspense fallback again for content that is already on screen.
- **Caveat:** do not use a transition for state that controls an input's `value`. Input updates must be synchronous. Use a separate synchronous state for the input, or `useDeferredValue` to let a derived value lag behind.
- Multiple concurrent transitions are batched together, and actions within a transition do not guarantee order.

The page's examples use React 19; the `useTransition` hook itself exists in React 18.3 [unverified: the fetched page does not state a version; React 18 added concurrent features including this hook, from general knowledge].

A filter that keeps the input responsive:

```tsx
import { useDeferredValue, useState, type ChangeEvent, type ReactElement } from "react";

interface Row {
  readonly id: string;
  readonly name: string;
}

export function FilterableList({ rows }: { rows: readonly Row[] }): ReactElement {
  const [query, setQuery] = useState("");          // synchronous: drives the input
  const deferred = useDeferredValue(query);        // lags behind when rendering is slow
  const stale = deferred !== query;                // true while the list catches up
  const shown = rows.filter((row) => row.name.toLowerCase().includes(deferred.toLowerCase()));

  const onChange = (event: ChangeEvent<HTMLInputElement>): void => {
    setQuery(event.target.value);
  };

  return (
    <>
      <label>
        Search
        <input value={query} onChange={onChange} />
      </label>
      <p role="status" aria-live="polite">
        {stale ? "Updating" : `${shown.length} results`}
      </p>
      <ul aria-busy={stale}>
        {shown.map((row) => (
          <li key={row.id}>{row.name}</li>
        ))}
      </ul>
    </>
  );
}
```

Points to notice:

- The input uses `query` directly, so typing is never delayed (the caveat in the fetched page).
- The list uses `deferred`, so the expensive filter may lag.
- The status text is a polite live region, and it changes only when the lag starts or ends, so screen readers hear the result count and not every keystroke.
- `aria-busy` on the list signals it is updating.

`useDeferredValue` is available in React 18.3 [unverified: from general knowledge; the fetched page recommends it for the input case]. The filter above runs on every render of the deferred value, so a large list should also memoise `shown` on `deferred` and `rows`.

Transitions and accessibility: a transition that changes the visible tab or page must still move focus and announce the new state (§5, §7). A pending indicator must not be the only signal.

---

## 20. Comparison tables

### 20.1 Semantic element versus ARIA

| Need | Native | ARIA-based | Recommendation |
|---|---|---|---|
| Button | `<button>` | `div role="button" tabIndex` with handlers | Native |
| Link | `<a href>` | `span role="link"` | Native |
| Checkbox | `<input type="checkbox">` | `role="checkbox"` on a div | Native |
| Tabs | None (no native tabs) | `role="tablist"`, `tab`, `tabpanel` with arrows | ARIA, with the pattern |
| Dialog | `<dialog>` | `role="dialog"` on a div | Native where supported |
| Disclosure | `<details>` | `aria-expanded` button | Either; `details` is simpler |

### 20.2 Live region choice

| Message | Role | Politeness | Example |
|---|---|---|---|
| Save succeeded | `status` | polite | "Saved" |
| Form error after submit | `alert` or focused summary | assertive | "Fix 2 fields" |
| New data arrived | `status` | polite, rarely | "3 new orders" (throttled) |
| Background refresh | none | — | Do not announce |

### 20.3 Re-render control

| Tool | Cost | Benefit | When |
|---|---|---|---|
| Colocate state | None | Smaller re-render scope | Always first |
| Split context | Some code | Fewer readers re-render | Frequent and rare values mixed |
| `memo` | Comparison per render | Skips child render | Expensive child, stable props |
| `useMemo` | Dependency check | Skips expensive calculation | Measured hot spot |
| `useCallback` | Dependency check | Stable reference for memo children | Paired with `memo` |
| `useDeferredValue` | Extra render pass | Keeps input responsive | Filter over large data |
| Virtualization | Complexity | Few DOM nodes | Thousands of rows |
| Code splitting | Loading state | Smaller first load | Routes and heavy panels |

### 20.4 Contrast quick check

| Use | Minimum |
|---|---|
| Body text | 4.5:1 |
| Heading at 24 px or 18.66 px bold | 3:1 |
| Icon that carries meaning, input boundary | 3:1 |

---

# Part C. SATURN and close

## 21. In SATURN

Files read: `apps/web/src/components/ui/Table.tsx`, `apps/web/src/components/ui/DataTable.tsx`, `apps/web/src/components/ui/Tabs.tsx`, `apps/web/src/pages/orders/OrdersTable.tsx`, `apps/web/src/components/ui/ErrorState.tsx`, `apps/web/src/components/ui/Breadcrumbs.tsx` (by grep), `apps/web/src/components/ui/Toast.tsx` (by grep), `apps/web/src/layout/ProtectedRoute.tsx` (by grep), `apps/web/src/layout/OfflineBanner.tsx` (by grep), `apps/web/vite.config.ts`, `apps/web/package.json`, and the vite build output.

### 21.1 Table primitives

`Table.tsx` (verified):

- `Table` renders a `<table>` with `aria-label={ariaLabel}`. The label is a required prop (`ariaLabel: string` in `TableProps`), so every table gets a name at the type level.
- `TH` renders `<th scope="col">` with uppercase, bold caption-size text in `text-ink-600`, which passes contrast (7.09:1 on white, computed in §9).
- `THead`, `TR` and `TD` are thin wrappers. None of them memoise; they re-render with their parent, which is fine for their size.

`DataTable.tsx` (verified, 208 lines):

- Sortable headers set `aria-sort` on the sorted column (line 161 region) and show a decorative arrow with `aria-hidden="true"` and class `text-ink-400` (line 170). The arrow is decorative, so the 2.02:1 contrast is exempt, if the rule is applied (see §9 note on exemptions).
- Loading state: a `role="status"` with `aria-busy="true"` (line 75).
- Error and empty states reuse `ErrorState` and `EmptyState`, each with its own live role.
- Row rendering is `rows.map` inside `tbody` with `columns.map` per row (verified). There is no memoisation of rows; each render of `DataTable` re-renders all visible rows.

### 21.2 Tabs

`Tabs.tsx` (verified, 111 lines) implements the ARIA tabs pattern:

- `role="tablist"` with `aria-label`, `role="tab"` on buttons with `aria-selected`, `aria-controls` on the selected tab when a panel exists, and `role="tabpanel"` with `aria-labelledby` (verified).
- Keyboard: arrows move focus and select (automatic activation), Home and End jump to the ends, the direction is read from computed style and swaps arrows under RTL (verified).
- Focus moves programmatically to the new tab on arrow keys (verified in `focusAndSelect`).

This is a good implementation of the pattern. The one check left is that `Tab` out of the tablist goes to the panel content, which is standard behaviour in this pattern [unverified: not tested in a browser].

### 21.3 Orders table render path

`OrdersTable.tsx` (verified, 284 lines):

- Rows are `<Row>` (a `tr`) with `tabIndex={0}`, `onClick` to open the detail, and `onKeyDown` for Enter and Space.
- The order-number cell contains a real `<Link>` to the same detail page, with a visible focus outline (verified). So a keyboard user gets **two tab stops per row**: the row itself, then the link. This is a real finding. The row handler is a convenience for mouse and keyboard; the link is the accessible control. One of them should be removed from the tab order, most likely the row (`tabIndex` removed, with the Enter handler kept on the link path), or the row should be a link-only pattern. Fix belongs to Phase B; this document does not change the code.
- The selection checkbox stops propagation on click and keydown so that a checkbox click does not open the row (verified). This is the correct approach, and the checkbox has a per-row `aria-label` including the order number (verified).
- `rows.map` renders every row with no memo and no virtualization (verified). With pagination limiting the row count, this is acceptable; the limit is the thing to check.
- The shopify number line uses `dir="ltr"` for the mono text (verified), which keeps order numbers readable in RTL.

### 21.4 Bundle chunks from a vite build

A production build was run in this batch with the output written to the scratchpad, not to `apps/web/dist`, so no repository file changed [verified: `git status` for `apps/web` showed only the two files that were already modified before the batch]. Build tool: `vite build` from `apps/web`. The build reported success in about 1.2 seconds.

Largest JavaScript chunks, raw size (gzip in the build summary where shown):

| Chunk | Raw size | Gzip | Notes |
|---|---|---|---|
| `index-*.js` | 365.0 kB | 100.9 kB | Application entry and shared app code; the largest single chunk |
| `vendor-react-*.js` | 238.1 kB | 77.9 kB | React, React DOM, React Router, from `manualChunks` |
| `vendor-query-*.js` | 42.3 kB | 12.5 kB | TanStack Query, from `manualChunks` |
| `ProductDetailPage-*.js` | 27.0 kB | 7.3 kB | Route chunk |
| `OrderDetailPage-*.js` | 24.4 kB | 7.1 kB | Route chunk |
| `DashboardPage-*.js` | 19.7 kB | — | Route chunk (dashboard is lazy-loaded) |
| `LocationsPage-*.js` | 15.8 kB | — | Route chunk |
| `PlatformStorePage-*.js` | 15.8 kB | — | Route chunk |
| `IntegrationsPage-*.js` | 15.7 kB | — | Route chunk |
| `SupportPage-*.js` | 15.6 kB | — | Route chunk |

Findings:

- **The route split works.** The router has 54 `lazy:` entries (verified by grep in `app/router.tsx`), and the build produces one chunk per page. Dashboard, orders and detail pages are separate chunks.
- **The entry chunk is large.** At 365 kB raw, `index` holds more than the route code. Its content was not analysed in this batch. The likely causes are shared components, the layout shell, i18n strings for every language, and shared libraries. Analysing it with a bundle visualiser is the next step (open question).
- **The React vendor chunk is 238 kB raw**, which is typical for React with Router [unverified: no benchmark for comparison].
- **Gzip sizes** are the ones that matter for download time. The entry chunk is 100.9 kB gzip, which is the main budget item.

Note: `apps/web/package.json` runs `vite build && node scripts/precompress.mjs`, which also writes `.gz` and `.br` files. The batch build skipped that step (it used `vite build` alone), so the gzip sizes above come from Vite's own report, not from the precompress script [verified: the build summary printed gzip values].

### 21.5 Accessibility and performance in SATURN, short list

Accessibility:

1. `ink-400` text fails AA on white at 2.02:1 (computed). The 16 uses should be reviewed one by one; decorative uses are exempt, informative uses are not.
2. `ink-300` borders at 1.44:1 may fail 1.4.11 where the border is the only cue for a control boundary.
3. Orders rows create two tab stops per row (verified in code).
4. Live regions exist in several places (verified). Whether each is mounted before its text changes was not checked in full.
5. Tabs and tables follow the patterns well (verified).

Performance:

1. Route-level code splitting is in place (verified by the build).
2. The entry chunk is 365 kB raw; its contents are unanalysed.
3. No memoisation of table rows; acceptable for the page sizes in use [unverified data sizes].
4. No virtualization; acceptable with pagination [unverified data sizes].
5. No concurrent features (`useTransition`, `useDeferredValue`) in use (verified by grep in `apps/web/src`).
6. No React Compiler (verified in `package.json`).

---

## 22. Pitfalls checklist

Accessibility:

- [ ] `div` or `span` used as a button or link without the role, the focus, and the key handlers.
- [ ] Icon-only control with no accessible name.
- [ ] `aria-hidden` on focusable content.
- [ ] A row that is clickable with no link and no keyboard path.
- [ ] Two tab stops for one action.
- [ ] Focus lost when a dialog closes, or when a deleted item was focused.
- [ ] Live region mounted in the same render as its message (may not be announced).
- [ ] `assertive` used for ordinary messages.
- [ ] Errors shown in red only, with no text or `aria-invalid`.
- [ ] Informative text in a colour below 4.5:1, or a control boundary below 3:1.
- [ ] Placeholder used as the only label.
- [ ] Testing with `getByTestId` instead of `getByRole`.

Performance:

- [ ] Index used as a key on a list that reorders.
- [ ] Inline object or function passed to a memoised child.
- [ ] `useMemo` and `useCallback` added by habit, with no measurement.
- [ ] Missing dependencies in hooks.
- [ ] Context value created on every render and read by many components.
- [ ] Large state held high in the tree, re-rendering everything below.
- [ ] Route chunks with no fallback, or no error boundary for a failed chunk.
- [ ] Dynamic `import()` built from runtime data.
- [ ] A transition used for the state of a controlled input.
- [ ] Virtualization added to a list of a few hundred rows, which breaks find-in-page.
- [ ] Optimising without a profile.

---

## 23. Sources and verification

| Source | URL | Used for | Status |
|---|---|---|---|
| WCAG 2.2 Quick Reference | https://www.w3.org/WAI/WCAG22/quickref/ | 1.4.3 (4.5:1 and 3:1), 1.4.11 (3:1), 1.4.10 (320 px reflow) | Fetched. Cut off before 2.4.x, 2.5.x, 4.1.x. Those criteria are **[unverified]** here. |
| react.dev, useTransition | https://react.dev/reference/react/useTransition | §19: signature, `isPending`, non-blocking, controlled-input caveat | Fetched. The page's examples are React 19. |
| react.dev, memo | https://react.dev/reference/react/memo | §13 to §15: shallow comparison, inline props, React Compiler note | Fetched. |
| MDN, Container queries guide | https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Containment/Container_queries | Cross-reference only (doc 08) | Fetched in this batch (for doc 08). |

Cited in other docs but not fetched in this batch: MDN ARIA live regions (doc 02), the ARIA Authoring Practices tabs pattern (doc 01), react.dev `useSyncExternalStore` (docs 02, 08). They are cited here only by reference, and claims rest on those docs' verification.

Unverified claims in this document (summary, the marks in the text are the detail):

- WCAG 2.4.7, 2.4.11, 2.5.3, 2.5.8, 4.1.x and the 1.4.1 and 1.4.3 exemption wording (§5, §9, §21). The quick reference was cut off before these.
- Large-text definition in points and pixels (§9).
- Exemption of decorative and disabled text (§9).
- Screen-reader behaviour in general (§6). Guidance, not tested.
- The first rule of ARIA wording (§3).
- `react-hooks/exhaustive-deps` as the rule name, and whether SATURN's lint config enables it (§14).
- React 18.3 availability of `useTransition` and `useDeferredValue` (§19); the fetched page is React 19.
- React Compiler support on React 18 (§15); the compiler's stable status (§15).
- TanStack Virtual existence and API (§18).
- The virtualization accessibility costs (§18).
- The "5 to 50%" detection claim for automated accessibility scans (§10). It is a common estimate and is not sourced here.
- Lint plugin presence in SATURN (§10).
- `lang` attribute check for Arabic (§2).

---

## 24. Type-check record and open questions

Type-check: TypeScript and TSX blocks in this document were written to `/private/tmp/claude-502/s/616130458840/scratchpad/doc08-10/` and checked with `tsc --noEmit` using SATURN's strict options from `saturn/tsconfig.base.json` (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax`, `isolatedModules`). Results are in the handback report. Nothing was placed in `apps/web/src`.

Contrast values in §9 were computed by a script in the same folder (`contrast.mjs`) from the hex values in `apps/web/src/styles/globals.css`.

Open questions for the owner:

1. Should decorative `ink-400` uses stay, and should informative ones move to `ink-500` or darker (5.08:1 on white, 4.65:1 on the page background)?
2. Is `ink-300` the only cue for input boundaries in any form? If yes, a darker border token (3:1 minimum on white) is needed.
3. Should the order row keep its click and key handler, with the number link as the only tab stop?
4. Are live regions mounted before their messages in each place (ErrorState, EmptyState, Toast)?
5. What are the real order counts per list, so pagination limits and virtualization can be decided on data, not guesses?
6. What is inside the 365 kB entry chunk? A bundle visualiser run would answer it.
7. Does the owner want the React Compiler, and is an upgrade to React 19 on the table? Compiler support on React 18 is unresolved.
8. Is an automated accessibility scan (axe) part of the test suite, or a one-off check?
