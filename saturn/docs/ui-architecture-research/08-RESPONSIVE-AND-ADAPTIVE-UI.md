# 08. Responsive and Adaptive UI

Status: research, Batch 5. No application code was changed to write this document.
Related docs: [01, composition and the shell as a layout component](01-UI-ARCHITECTURE-FUNDAMENTALS.md), [02, `hidden` versus unmounting the drawer](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md), [03, the drawer open/closed state](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md), [04, role-based navigation items](04-ROLE-BASED-UI-AND-PERMISSIONS.md), [05, navigation and the URL](05-ROUTING-AND-NAVIGATION-ARCHITECTURE.md), [06, drawers and the overlay stack](06-MODALS-DRAWERS-AND-OVERLAY-MANAGEMENT.md), [07, form layout on small screens](07-FORMS-AND-INTERACTION-STATES.md). Accessibility and rendering cost are in [10](10-ACCESSIBILITY-AND-RENDERING-PERFORMANCE.md); dynamic widget layouts are in [09](09-DYNAMIC-AND-SERVER-DRIVEN-UI.md).

Glossary terms follow [RESEARCH_PLAN.md §4](RESEARCH_PLAN.md).

**Verification legend.** Claims marked **[verified]** were read in a fetched official page or in SATURN source during this batch. Claims marked **[unverified]** come from general knowledge or from a page that was cut off before the relevant text. Each such claim should be checked before it becomes a decision.

---

## Contents

1. Mental model: three inputs that change the UI
2. Mobile-first and `min-width` queries
3. Breakpoints: where they come from and how to pick them
4. Media queries versus container queries
5. Flex and grid: which one for which job
6. Viewport rendering in CSS versus JavaScript
7. Mobile versus desktop navigation
8. Pointer, hover and touch
9. Touch target sizes (WCAG 2.2)
10. Reduced motion
11. Contrast, `forced-colors` and high-contrast modes
12. Dark mode and theme switching (research only)
13. Density modes
14. Logical properties and RTL
15. Comparison tables
16. In SATURN
17. Pitfalls checklist
18. Sources and verification

---

## 1. Mental model: three inputs that change the UI

A responsive interface answers to three different inputs. Mixing them up is the most common cause of bugs in this area.

| Input | Question it answers | Example | Changes when |
|---|---|---|---|
| Viewport width and height | How much room is there? | A 390 px phone, a 1440 px laptop | Rotation, window resize, zoom |
| Container width | How much room does this component get? | A card in a 300 px sidebar | Parent layout changes, not the window |
| Input capability | How does the person point? | Finger (`pointer: coarse`), mouse (`pointer: fine`) | Device, rarely at runtime |
| User preference | What did the person ask for? | Reduced motion, more contrast, forced colours, text size | OS or browser setting |

Every responsive decision is a choice of which input to read. The rest of the document keeps coming back to this table.

```mermaid
flowchart TD
  VP[Viewport size] -->|media query or matchMedia| SHELL[App shell: sidebar as drawer or rail]
  CT[Container size] -->|container query| CARD[Component: table to list, card layout]
  PT[Pointer and hover capability] -->|pointer, hover media| CTRL[Target size, hover-only affordances]
  PREF[OS and browser preferences] -->|reduced-motion, contrast, forced-colors| STYLE[Motion, colours, borders]
  SHELL --> OUT[Rendered page]
  CARD --> OUT
  CTRL --> OUT
  STYLE --> OUT
```

The shell should respond to the viewport. A reusable card should respond to its container, so it works in a wide page and in a narrow side panel alike. Preferences should be honoured everywhere and never be a special layout.

---

## 2. Mobile-first and `min-width` queries

"Mobile-first" means the base CSS is written for the smallest screen, and larger screens add rules with `min-width` media queries. The opposite, desktop-first, writes the wide layout and then undoes it with `max-width` rules.

```css
/* Mobile-first: base = small, add complexity upward. */
.order-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 0.75rem;
}

@media (min-width: 768px) {
  .order-grid {
    grid-template-columns: 2fr 1fr;
    gap: 1.25rem;
  }
}
```

Why it matters:

- A phone that does not understand a rule ignores it, so the base layout still works. Desktop-first rules fail the other way: an old browser gets the wide layout on a phone.
- Each `min-width` query is a promise "from here up, this is better." It is easier to reason about than a series of ranges.
- A mobile-first base is the smallest set of CSS for the most constrained device. It is also where the first render cost is paid.

Mobile-first is a way of writing CSS. It does not mean "phone design only". A desktop console may have a mobile base that is simply a single column with a drawer for navigation.

SATURN is mobile-first in its Tailwind classes. Unprefixed utilities apply everywhere and `md:` / `lg:` add desktop behaviour (for example `md:sticky md:top-0 md:flex` on the sidebar, §16). The rule is correct, but several components are not mobile-first (for example some tables; see §16).

---

## 3. Breakpoints: where they come from and how to pick them

A breakpoint is a viewport width where the layout changes. Good breakpoints come from the content, not from a list of devices.

Tailwind v3 ships with a default set of named screens. SATURN's `tailwind.config.ts` does not override `screens` (checked with a search for the key; the file has no `screens` entry), so the defaults apply. The defaults are, as published by Tailwind v3 [unverified against the live docs in this batch]:

| Name | Min width | Typical use in SATURN |
|---|---|---|
| `sm` | 640 px | Hides the locale pill on small screens (`hidden ... sm:inline-flex`) |
| `md` | 768 px | Sidebar becomes a fixed column; search field appears |
| `lg` | 1024 px | User name in the top bar; keyboard shortcut hint |
| `xl` | 1280 px | Not used by the files read in this batch |
| `2xl` | 1536 px | Not used by the files read in this batch |

Rules for choosing:

1. Pick a breakpoint where the layout breaks, then write it down. Resizing the browser and noting the width where something overlaps is more reliable than copying numbers.
2. Use few breakpoints. Three or four cover most consoles. Each new one doubles the states to test.
3. Keep breakpoints in one place. Tailwind's `screens` in `tailwind.config.ts` is that place. A raw `@media (min-width: 768px)` in a component is a second copy that will drift.
4. Do not use device names as breakpoints ("iPhone", "iPad"). Devices change; content widths do not.
5. Test at a few widths that are not breakpoints too (320, 390, 1024, 1440). Layout bugs often sit between breakpoints.

A subtle point: the viewport width used by a media query includes the scrollbar on most desktop browsers, so a `min-width: 768px` rule switches at 768 px of the whole window, not of the page area. Container queries (§4) avoid this.

WCAG 2.2 criterion 1.4.10 Reflow [verified in the WCAG 2.2 quick reference fetched for this batch] asks that vertically scrolling content works at a width equivalent to 320 CSS pixels without two-dimensional scrolling (with exceptions for some content). That is a useful floor: test at 320 px.

---

## 4. Media queries versus container queries

A **media query** reads the viewport (or the device). A **container query** reads the size of an ancestor that has been marked as a container. The MDN page on container queries, fetched for this batch, states the contrast directly: media queries apply styles based on the viewport and device, while container queries apply styles based on attributes of an element's container, including its size [verified, MDN container queries guide].

```css
/* The container: a card's parent that defines the reading width. */
.panel {
  container-type: inline-size;
  container-name: panel;
}

/* The component: reacts to the panel's width, not the window's. */
@container panel (width > 700px) {
  .card h2 {
    font-size: 2em;
  }
}
```

The MDN guide lists three `container-type` values [verified]:

- `size`: queries can read both inline and block dimensions. It applies size containment, so the element's size cannot depend on its children. Use it only when the height is fixed.
- `inline-size`: queries read the width. It applies inline-size containment, so the element's width cannot depend on its content. This is the usual choice.
- `normal`: the default. The element is not a size container, but it can still be the target of style queries or name-only queries.

Choosing between them:

| Question | Media query | Container query |
|---|---|---|
| Should the sidebar become a drawer? | Yes: it depends on the whole window | No: the window is not the sidebar's container |
| Should a card switch to a horizontal layout in a narrow column? | Poor: the window may be wide while the column is narrow | Yes: it reads the column |
| Should the page header wrap its actions? | Either | Either, but container wins when the header sits in a panel |
| Does the browser support it? | Yes, everywhere in use | Support is wide in current browsers; check the target matrix before you rely on it without fallback [unverified for this project's browser list] |

Two practical rules:

1. **Use media queries for page-level structure** (shell, navigation, the main column). These answer "what is the screen."
2. **Use container queries for reusable components** (a card, a table cell group, a widget). These answer "how much room do I have here."

Two cautions:

- A container query cannot style the container itself. Its target must be a descendant. Put the query on the children, as in the example above.
- `container-type: size` and `inline-size` add containment. An element with containment may have a width that does not grow with its content. Check that the layout still fits before adding it to a flex row.

Tailwind CSS: the v3 config in SATURN does not register a container-query plugin, so `@container` rules would be written by hand in CSS. [unverified: whether Tailwind v3 needs a separate plugin for `@container` variants; this batch read the config but did not install the plugin.]

---

## 5. Flex and grid: which one for which job

Both are layout systems that adapt to space. The usual rule: use grid when rows and columns both matter, and flex when items sit along one axis and may wrap.

| Need | Use | Why |
|---|---|---|
| A toolbar of buttons that wraps | Flex with `flex-wrap` | One axis, items keep their natural size |
| A row of KPI tiles that grow equally | Grid with `repeat(auto-fit, minmax(...))` | Columns are shared across rows |
| A page with sidebar and main column | Grid or flex with a fixed sidebar | Two regions of different rule |
| A label and input pair | Flex row, stacking on small screens | One axis |
| A form with aligned labels and fields | Grid with two columns | Labels must line up vertically |

The most useful grid pattern for responsive cards needs no media query:

```css
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
  gap: 1rem;
}
```

The tiles wrap to as many columns as fit, each at least 14 rem wide. This is adaptive without a breakpoint. The cost: the number of columns changes with the width, so the last row may hold one tile. Accept it or use fixed breakpoints when a row must always line up.

Two common bugs:

- **Flex children do not shrink below their content width.** A flex item's default `min-width` is `auto`, so a long word or table pushes the row wider than the screen. Set `min-w-0` on the item that should shrink (Tailwind: `min-w-0`).
- **Grid columns of `1fr` can overflow.** `1fr` means `minmax(auto, 1fr)`, so a wide child can force the track wider. Use `minmax(0, 1fr)` when the content may be wide.

---

## 6. Viewport rendering in CSS versus JavaScript

Most responsive layout should be CSS: the browser switches layouts without React re-rendering anything. Sometimes JavaScript must know the viewport, for example to render a different component tree (a mobile list versus a desktop table), to lazy-load a heavy view only on desktop, or to choose an interaction (drag versus tap).

The rule: **switch CSS when the difference is presentation; switch JavaScript when the difference is behaviour or the set of components.**

### 6.1 Reading a media query in JavaScript

`window.matchMedia(query)` returns a `MediaQueryList`. Its `matches` is a boolean at the moment of the call. To react to changes, subscribe to the `change` event. In React 18, `useSyncExternalStore` is the correct hook for reading an external mutable value, because it handles subscription and tearing correctly. The React documentation for `useSyncExternalStore` [verified, React docs were cited in doc 02] describes it as the way to subscribe to an external store.

```tsx
import { useSyncExternalStore } from "react";

/**
 * Reactive media query. Returns true when the query matches.
 * Server rendering: pass `serverValue` so the first render is deterministic.
 */
export function useMediaQuery(query: string, serverValue = false): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      // addEventListener on MediaQueryList is the modern form; older Safari
      // needed addListener. Both are fine; this uses the modern one.
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}
```

Notes on this code:

- `subscribe` is passed as a function that returns an unsubscribe function. If you pass an inline arrow, it is recreated every render; React then resubscribes on each render. For a hook used in many places, define the subscribe function with a stable reference per query (for example a `Map` cache keyed by query). This is a performance note, not a correctness bug.
- The third argument is used only during server rendering and hydration. This SPA does not server-render, so it is harmless here; it documents the intent.
- The snapshot function must return a value that is equal between calls when nothing changed. `matches` is a boolean, so it is safe.

Usage:

```tsx
export function ShellMode(): JSX.Element {
  const desktop = useMediaQuery("(min-width: 768px)");
  return desktop ? <p>desktop shell</p> : <p>mobile shell</p>;
}
```

### 6.2 SATURN's current approach

`AppShell.tsx` reads `window.matchMedia("(min-width: 768px)")` inside an event handler (`toggleSidebar`) to decide whether the toggle collapses the sidebar or opens the drawer. That is a one-off read at click time, so it is correct and it does not subscribe. The sidebar itself is switched in CSS with `hidden`, `md:flex` and `md:sticky` (see §16). Both approaches coexist. That is fine, but the two must agree on 768 px. Today they agree only because both use the same number, written in two places.

### 6.3 CSS versus JavaScript in a table

| Situation | Better | Reason |
|---|---|---|
| Hide a column on phones | CSS (`hidden md:table-cell`) | Same DOM; no re-render |
| Replace a table with cards on phones | Either; CSS if both are in the DOM, JS if only one should be rendered | Two DOM trees double the nodes and the accessibility noise |
| Load a heavy chart only on desktop | JS (lazy and conditional) | Avoids downloading the chart on phones |
| Change a drag handle to a tap button | JS, or better, a `pointer` query for the handle | Different behaviour, not just layout |

Rendering both trees and hiding one with CSS is a known trade-off. It keeps layouts in sync and costs memory. It also puts duplicate content in the accessibility tree unless one copy is hidden with `hidden` (which removes it from the tree) rather than with a visual-only rule. Doc [02](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md) covers hide versus unmount in detail.

---

## 7. Mobile versus desktop navigation

The sidebar on desktop is a permanent column. On a phone, it cannot be permanent: it takes most of the screen. The common responses are:

| Pattern | Phone | Desktop | Notes |
|---|---|---|---|
| Drawer | Off-canvas panel over content, opened by a menu button | Permanent column or collapsed rail | SATURN's current pattern |
| Bottom navigation | Four to five tabs at the bottom | Not used | Good for apps with few top-level areas; a console has many |
| Rail | Icons only | Icons only, labels on hover | Saves width; needs labels for screen readers |
| Hamburger over everything | Menu replaces content | Same | Hides navigation; avoid on desktop |

A drawer is an overlay, so it has the overlay duties described in [06](06-MODALS-DRAWERS-AND-OVERLAY-MANAGEMENT.md): focus must move into it when it opens, Escape must close it, focus must return to the button that opened it, and the page behind should not be scrolled or tabbed into. A visual overlay with only a click handler is not enough.

Checklist for a mobile drawer:

1. The open state is in one place (a boolean or a small state machine, see [03](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md)).
2. Escape closes it.
3. Clicking the backdrop closes it.
4. Choosing a link closes it (otherwise it covers the new page).
5. On widening to desktop, the drawer state is reset or reinterpreted, so it does not stay "open" as an invisible overlay.
6. Focus moves into the drawer on open and returns to the trigger on close.
7. It is removed from the accessibility tree when closed (`hidden` or `inert`), not only moved off-screen.

Items 5 and 6 are the usual gaps. In SATURN's `AppShell.tsx`, the Escape handler closes the drawer, the backdrop is a button-like overlay with `aria-label`, and the sidebar is `hidden` when closed on small screens (verified in source; see §16). Focus management for the drawer open/close was not found in the files read in this batch [verified by reading; not tested in a browser here].

---

## 8. Pointer, hover and touch

Screen size is a poor proxy for input. A large touch screen and a small laptop with a trackpad both exist. The `pointer` and `hover` media features describe the input:

```css
/* The primary pointing device is a finger or stylus. */
@media (pointer: coarse) {
  .icon-button {
    min-width: 44px;
    min-height: 44px;
  }
}

/* A mouse-like device that can hover. */
@media (hover: hover) and (pointer: fine) {
  .row-actions {
    opacity: 0;
  }
  .row:hover .row-actions,
  .row:focus-within .row-actions {
    opacity: 1;
  }
}
```

Rules:

- **Never hide an essential action behind hover alone.** On a touch screen, `:hover` may never fire, or fires on tap and stays stuck. Use `(hover: hover)` to enable hover-only affordances, and always show the action when `(hover: none)`.
- **Reveal on `:focus-within` as well as `:hover`.** Keyboard users need the action visible too.
- **`pointer: coarse` is the signal for larger targets** (§9), but size the target by default and use the media query only to enlarge what is already small.
- Pointer media features describe the primary input. A device can have both. Do not assume one.

The MDN references for `pointer` and `hover` were not fetched in this batch [unverified: standard media features; behaviour as described from general knowledge].

---

## 9. Touch target sizes (WCAG 2.2)

A touch target is the area a finger or pointer can activate. Small targets cause missed taps, especially for older or one-handed users.

What the standards say:

| Criterion | Level | Size rule | Status in this batch |
|---|---|---|---|
| 2.5.8 Target Size (Minimum) | AA | At least 24 by 24 CSS pixels, with exceptions (spacing, equivalent control, inline text links, user-agent controlled, essential size) | [unverified: the quick reference fetched was cut off before 2.5.x; the 24 px figure and exceptions are from the WCAG 2.2 specification as known in general and must be checked against the official text] |
| 2.5.5 Target Size (Enhanced) | AAA | At least 44 by 44 CSS pixels, with fewer exceptions | [unverified: same reason] |

Two facts that were verified: the WCAG 2.2 quick reference is the right page for these numbers, and the criteria are part of WCAG 2.2 [verified; the quick reference was fetched]. The exact values above are not verified from the fetched text and must be confirmed before a design decision cites them.

Design guidance that works in practice:

- Aim for **44 by 44 CSS px** for primary touch controls. It meets the AAA figure and is comfortable.
- A 24 px target meets AA only if the spacing exception applies (other targets are far enough away). Do not rely on that exception for a dense table with actions every 24 px.
- Count the padding, not only the glyph. A 16 px icon in a 44 px box is a 44 px target.
- Row-level actions in a dense table are the usual problem. Make the row tappable and the icons inside it at least 24 px, or use a menu.

SATURN's `IconButton` uses `h-11 w-11` (44 px) for its box (verified in source). The top bar's locale button is `h-10` (40 px) (verified). Compact density (§13) reduces cell padding in table rows, which can shrink row height for actions placed in cells; the size of the action buttons in compact mode was not measured in this batch.

---

## 10. Reduced motion

Some people get dizziness or nausea from animation. The media feature `prefers-reduced-motion` reports this preference. The rule is to honour it by removing or softening motion, not by removing the content.

```css
@media (prefers-reduced-motion: reduce) {
  .animate-fade-up {
    animation: none;
  }
}
```

Three things to get right:

1. **Remove the motion, not the state.** If an element animates in and then appears, the end state must still be shown. Setting `animation: none` jumps to the final style, which is correct for most fades.
2. **Cover transitions as well as animations.** `transition` also moves things. A width transition in a sidebar is motion. Either add `transition: none` under the query or accept a short, non-spatial fade.
3. **Do not rely on JavaScript libraries to check the preference.** The CSS query covers CSS. JavaScript animations need `matchMedia("(prefers-reduced-motion: reduce)")` checked at the point of starting the animation.

Scope in SATURN: `globals.css` has one reduced-motion rule, covering `.animate-fade-up` only (verified in source). The sidebar uses `transition-[width] duration-200` (verified in `Sidebar.tsx`) and is not covered by that rule. Other transitions in the codebase were not audited in this batch.

---

## 11. Contrast, `forced-colors` and high-contrast modes

Contrast has three layers:

1. **Text contrast (WCAG 1.4.3, AA).** Normal text needs a contrast ratio of at least **4.5:1**. Large text (18.66 px bold or 24 px regular, as defined by WCAG) needs **3:1**. [verified in the WCAG 2.2 quick reference: 4.5:1 for text and 3:1 for large-scale text.]
2. **Non-text contrast (WCAG 1.4.11, AA).** Icons that carry meaning, input borders needed to identify a control, focus indicators and chart segments need **3:1** against adjacent colours. [verified: 1.4.11 is at 3:1 in the quick reference.]
3. **Forced colours.** Windows High Contrast and some browser modes replace the page's colours with a small system palette. The media feature `forced-colors: active` tells CSS this is happening. Shadows and background images are often dropped.

A rule for SATURN-like systems: **do not use box-shadow as the only border.** SATURN's `shadow-sm` and `shadow-md` definitions include `0 0 0 1px rgba(...)` rings (verified in `tailwind.config.ts`). In `forced-colors: active`, box-shadow is generally not drawn, so cards and inputs that depend on the ring can lose their outline. This is a reasoned risk, not a tested one [unverified in a browser].

```css
/* Give the outline a real border that forced-colors keeps. */
@media (forced-colors: active) {
  .card,
  .input {
    border: 1px solid CanvasText;
  }
}
```

`prefers-contrast: more` is a separate preference: the person asked for more contrast. It is not the same as forced colours. A design can respond to it with stronger borders and darker text. [unverified: browser support details for `prefers-contrast` were not fetched.]

Focus indicators are covered by WCAG 2.4.7 and by 2.4.11 Focus Not Obscured in 2.2. The quick reference was cut off before 2.4.x, so those criteria are not quoted here. See [10](10-ACCESSIBILITY-AND-RENDERING-PERFORMANCE.md) for focus detail.

---

## 12. Dark mode and theme switching (research only)

This section is research. The owner's redesign direction says **no dark mode for now** (RESEARCH_PLAN, "Owner decisions", item 3). The notes exist so that a future choice is informed.

Mechanisms:

- `prefers-color-scheme: dark` reports the OS setting.
- The CSS property `color-scheme` tells the browser which native controls (scrollbars, form fields) to draw in dark or light. It must be set even when only custom colours are used, or native parts look wrong.
- A class or data attribute on `<html>` (for example `data-theme="dark"`) is the usual way to let the user override the OS.

Trade-offs:

| Approach | Pros | Cons |
|---|---|---|
| Follow OS only | No UI to build; respects the choice | Cannot be overridden per app |
| User toggle stored in localStorage | Explicit choice | Flash of wrong theme on load unless set before render |
| Both (OS default, user override) | Common in mature apps | More states to test |

Contrast must be checked again for each theme. A colour that passes 4.5:1 on white may fail on near-black with the same hue. Tokens (CSS variables, as in SATURN's `globals.css`) make this possible, because each theme redefines the same names.

For SATURN specifically: `globals.css` defines the palette as CSS variables mirrored in Tailwind (verified in the RESEARCH_PLAN §1 table and in `tailwind.config.ts`). A future theme would be a second set of values. No theme switching code was found in the files read in this batch.

---

## 13. Density modes

Density is how much space the UI uses. A compact mode fits more rows; a comfortable mode is easier to scan and tap. Density is a **user preference** that changes spacing across many components at once, so the best place for it is a single attribute on the root element, read by CSS.

SATURN's implementation (verified in `lib/ui-prefs/density.ts`):

- Two values: `"comfortable"` (default) and `"compact"`.
- The choice is stored in `localStorage` under a key, and reloaded at module start.
- `applyDensity` sets `document.documentElement.dataset.density`, so dialogs and drawers that render into `<body>` also follow it. The code comment says this is the reason it is on `<html>` and not a wrapper.
- `useDensity` uses `useSyncExternalStore` with a subscribe function that lets components re-render when the density changes. The server snapshot returns `"comfortable"`.
- CSS in `globals.css` reads the attribute: `html[data-density="compact"] td` and `th` reduce vertical padding to `0.375rem` (verified).

A simplified version of the store, reproduced for the type check in this batch (the real file is in `lib/ui-prefs/density.ts`):

```tsx
import { useSyncExternalStore } from "react";

export type Density = "comfortable" | "compact";

const listeners = new Set<() => void>();
let current: Density = "comfortable";

export function setDensity(next: Density): void {
  current = next;
  document.documentElement.dataset.density = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDensity(): Density {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => "comfortable",
  );
}
```

Points to notice:

- The subscribe function returns a cleanup that removes the listener. Returning `listeners.delete(listener)` directly would return a boolean, not a function, which is a bug the type checker catches.
- Density is a store outside React, which is a reasonable choice because it is global and read by many components. The alternative is a context provider at the root. Doc [03](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md) compares the options.
- A density attribute on `<html>` means density is a CSS concern first. Components should not branch on it in JavaScript unless the content changes (for example to hide secondary text in compact rows).

Density and accessibility pull in opposite directions. Compact rows reduce target size (§9) and can break reflow (§3). Keep compact mode to padding and gaps, and keep the touch targets of actions.

---

## 14. Logical properties and RTL

SATURN is bilingual, with Arabic in right-to-left direction. The rule: **write layout with logical properties (start/end, inline/block) instead of physical ones (left/right).** Then the same CSS works in both directions.

| Physical | Logical | Tailwind v3 example |
|---|---|---|
| `left: 0` | `inset-inline-start: 0` | `start-0` |
| `margin-left` | `margin-inline-start` | `ms-4` |
| `padding-right` | `padding-inline-end` | `pe-4` |
| `text-align: left` | `text-align: start` | `text-start` |

Tailwind v3's `start-*` and `ms-*` utilities map to these logical properties [unverified for the exact version; SATURN uses `start-0` in `Sidebar.tsx` (verified), so the mapping is in use]. The `rtl:` variant applies styles under `dir="rtl"`. SATURN uses it for the collapse chevron: `-rotate-90 rtl:rotate-90` (verified in `Sidebar.tsx`).

Two direction-specific details in SATURN:

- The tabs component reads direction and swaps the arrow keys (`ArrowLeft` and `ArrowRight` swap when `rtl`) (verified in `components/ui/Tabs.tsx`). Keyboard direction follows the visual direction, which is the right behaviour.
- Icons that imply direction (chevrons, arrows, progress) must be mirrored. Icons that do not (a magnifying glass, a check mark) must not be.

Known gap: any remaining physical utilities (`left-`, `right-`, `ml-`, `mr-`, `pl-`, `pr-`) would not flip. A search for them in `apps/web/src` was not run in this batch, so the count is unknown [open question].

---

## 15. Comparison tables

### 15.1 Layout tools

| Tool | Reads | Reacts without JS | Best for | Watch out for |
|---|---|---|---|---|
| Media query | Viewport, device, preferences | Yes | Page shell, navigation, global spacing | Viewport includes scrollbar; one copy per number |
| Container query | Ancestor size | Yes | Reusable components | Needs a container element; containment side effects |
| `matchMedia` in JS | Viewport | No (JS decides) | Different component trees, behaviour | Must subscribe to be reactive |
| `useSyncExternalStore` for media | Viewport, reactively | No | Reactive JS branches in React 18 | Keep subscribe stable |
| Flex | One axis | Yes | Toolbars, rows | `min-w-0` for shrinking |
| Grid with `auto-fit` | Both axes | Yes | Card and KPI grids | Last row may look uneven |

### 15.2 Navigation patterns

| Pattern | Phone fit | Desktop fit | Accessibility duties |
|---|---|---|---|
| Drawer | Good | Poor as the only pattern | Focus in and out, Escape, backdrop, inert background |
| Permanent sidebar | Poor | Good | Landmark `nav`, current page marked |
| Collapsible rail | Poor | Good | Labels still available to assistive tech |
| Bottom bar | Good for 3 to 5 items | Not used | Thumb reach; limited items |

### 15.3 Preferences

| Preference | Media feature | Response | Verified here |
|---|---|---|---|
| Motion | `prefers-reduced-motion` | Remove animation | [unverified: MDN page not fetched in this batch; syntax from general knowledge] |
| Forced colours | `forced-colors` | Give borders real colour | [unverified] |
| More contrast | `prefers-contrast` | Stronger borders | [unverified] |
| Colour scheme | `prefers-color-scheme` | Dark or light | [unverified] |

---

## 16. In SATURN

Files read for this section: `apps/web/tailwind.config.ts`, `apps/web/src/styles/globals.css`, `apps/web/src/layout/AppShell.tsx`, `apps/web/src/layout/Sidebar.tsx`, `apps/web/src/layout/Topbar.tsx`, `apps/web/src/components/ui/IconButton.tsx`, `apps/web/src/lib/ui-prefs/density.ts`, `apps/web/src/components/ui/Table.tsx`.

### 16.1 Breakpoints and Tailwind

- `tailwind.config.ts` has no `screens` override, so Tailwind's defaults apply [verified by search]. The breakpoints in use are `sm`, `md` and `lg` (verified in Topbar and Sidebar classes).
- The mobile/desktop boundary is 768 px in two places: `DESKTOP_QUERY = "(min-width: 768px)"` in `AppShell.tsx` (verified) and the `md:` classes in `Sidebar.tsx` (verified). They agree, but nothing links them. Changing one without the other would desynchronise the toggle from the layout. Move the number into one shared constant or one `screens` entry.
- Font stack: `Nunito Sans`, `Cairo`, then system UI (verified in `tailwind.config.ts`). Cairo is the Arabic face, which matters for line height in RTL (a visual check was not done).

### 16.2 Shell and drawer

- `AppShell.tsx` owns `mobileOpen` and `collapsed`. The toggle asks `matchMedia` at click time: on desktop it collapses, on mobile it opens the drawer (verified).
- The drawer scrim is a full-screen element `fixed inset-0 z-30 bg-ink-900/40 md:hidden`, with an `aria-label` (verified). Escape closes it (verified in the keydown handler).
- Changes of state on route change: not verified in this batch.
- The main content uses `px-4 pb-28 pt-6 lg:px-8` and `max-w-content` (verified). The large bottom padding (`pb-28`) leaves room for the sync floating button; this is a good example of a layout decision that depends on another component.

### 16.3 Sidebar as drawer

`Sidebar.tsx` (verified):

- Mobile: `fixed inset-y-0 start-0 z-40 flex w-64` when open, `hidden` when closed.
- Desktop (`md:`): `md:sticky md:top-0 md:flex`, width `md:w-16` when folded and `md:w-64` otherwise.
- Height `h-dvh` with `overflow-y-auto` lets a long menu scroll on phones. `dvh` accounts for mobile browser toolbars [unverified: general knowledge of `dvh`].
- Sections use `aria-expanded`, `aria-controls` and `hidden` on the list, and the list stays mounted so `aria-controls` always points at it (verified). This is a good example of `hidden` used for accessibility correctness.
- Transitions: `transition-[width] duration-200` (verified). Not covered by reduced-motion CSS (§10).

Gap: the drawer does not appear to move focus into the panel on open or return it on close (not found in the read files). A keyboard user who opens the drawer may tab into the page behind it. Test in a browser before changing.

### 16.4 Top bar

`Topbar.tsx` hides parts by breakpoint (verified):

- Search field: `hidden ... md:block`.
- Shortcut hint: `hidden ... lg:inline-flex`.
- Locale switch: `hidden ... sm:inline-flex`, height `h-10`.
- Compact-rows toggle: `hidden sm:inline-flex`, with `aria-pressed` (verified).
- The menu toggle `IconButton` with `aria-label` is always visible (verified).

Hiding controls with `hidden` on small screens removes them from the accessibility tree too, which is correct: they are not available. The risk is that a feature becomes impossible on phones. The compact toggle, for example, is invisible below 640 px. Whether that is acceptable is an owner decision (open question).

### 16.5 IconButton sizes

`IconButton.tsx` uses `h-11 w-11` (44 px) with a hover background and disabled opacity (verified). That meets the WCAG 2.5.5 Enhanced figure, if the numbers in §9 are confirmed. The top bar locale pill at `h-10` (40 px) is below 44 px but above 24 px; that is an AA question if the criterion's exception does not apply (§9).

### 16.6 Density

`lib/ui-prefs/density.ts` and `globals.css` (verified) implement the compact mode described in §13. The comfortable default keeps the normal padding; compact sets `td` and `th` vertical padding to `0.375rem`. Compact mode only changes padding, which is the right kind of change. Whether the action buttons inside compact rows still meet the target size was not measured.

### 16.7 Reduced motion and forced colours

- Reduced motion: one rule, for `.animate-fade-up` (verified). Coverage is partial (§10).
- Forced colours: no `forced-colors` rules were found in `globals.css` (verified by search). The box-shadow ring in `tailwind.config.ts` is a risk (§11).

### 16.8 What to improve (input for Phase B)

1. Move the 768 px number into one place, and use it in both the JS and the CSS.
2. Add focus handling to the drawer (move in, return, trap or inert the background).
3. Extend reduced-motion rules to the sidebar transition and other `transition` uses.
4. Add a `forced-colors` rule that gives cards and inputs a real border.
5. Confirm the size of action buttons in compact rows.
6. Decide whether compact mode and the search field should be reachable on phones.

---

## 17. Pitfalls checklist

- [ ] Desktop-first `max-width` rules that break on old devices.
- [ ] Breakpoints chosen from device names, not from where the layout breaks.
- [ ] The same breakpoint number in two files with no shared constant.
- [ ] Media queries used for a reusable card that lives in narrow panels.
- [ ] Container queries set on the element they should style (the container must be an ancestor).
- [ ] Flex items that do not shrink because of `min-width: auto`.
- [ ] `1fr` grid tracks that overflow with wide content (`minmax(0, 1fr)` fixes it).
- [ ] A drawer with no Escape, no backdrop close, no focus move, or no return of focus.
- [ ] Hover-only actions that never appear on touch screens.
- [ ] Touch targets smaller than 24 px, or dense rows with 24 px actions and no spacing.
- [ ] Motion that ignores `prefers-reduced-motion`, including transitions.
- [ ] Borders drawn only with box-shadow, lost under `forced-colors`.
- [ ] Physical properties (`left`, `ml-`) that do not flip for Arabic.
- [ ] A dark theme added without re-checking contrast in each theme.
- [ ] Density changes that reduce the size of action targets.
- [ ] A mobile view with a feature removed and no alternative.

---

## 18. Sources and verification

| Source | URL | Used for | Status |
|---|---|---|---|
| WCAG 2.2 Quick Reference | https://www.w3.org/WAI/WCAG22/quickref/ | 1.4.3 (4.5:1 and 3:1), 1.4.11 (3:1), 1.4.10 (320 px reflow) | Fetched. The page was cut off before 2.4.x, 2.5.x and 4.1.3. |
| MDN, Container queries guide | https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Containment/Container_queries | Media versus container queries, `container-type` values, `@container` syntax | Fetched. Browser support statement not in the fetched text. |
| React docs, useSyncExternalStore | https://react.dev/reference/react/useSyncExternalStore | Subscription model for `useMediaQuery` and `useDensity` | Cited from doc 02 and the SOURCE_REGISTER. Not re-fetched in this batch. |

Not fetched in this batch (budget): WCAG 2.5.5 and 2.5.8 text, MDN `forced-colors`, `prefers-contrast`, `pointer` and `hover` media features, Tailwind v3 `screens` and `@container` docs. Claims that depend on them are marked **[unverified]**.

Unverified claims in this document:

- The Tailwind v3 default breakpoint values (§3).
- Whether Tailwind v3 needs a plugin for `@container` (§4).
- The 24 px and 44 px target-size values and their exceptions (§9). The 44 px figure is the AAA target in WCAG 2.2 as commonly described; confirm it before citing.
- Browser support for container queries in the project's target browsers (§4).
- The effect of `forced-colors` on box-shadow borders (§11). It is a reasoned risk, not a browser test.
- `prefers-contrast` behaviour (§11).
- `dvh` behaviour on mobile browsers (§16.3).
- The count of physical utilities still in the codebase (§14).

---

## Verification log for this document

- Code blocks in this document that are TypeScript or TSX were type-checked in the scratchpad folder `/private/tmp/claude-502/s/616130458840/scratchpad/doc08-10/` with SATURN's strict options (see the report for the result). They were not placed in `apps/web/src`.
- CSS blocks were not compiled. They are short and use standard properties.
- SATURN file claims were checked by reading the source and by `grep` in this batch. Nothing was run in a browser; the drawer, reduced-motion and `forced-colors` claims are static findings.
