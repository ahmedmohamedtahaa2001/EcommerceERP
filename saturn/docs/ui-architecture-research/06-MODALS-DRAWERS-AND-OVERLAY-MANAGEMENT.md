# 06. Modals, Drawers and Overlay Management

Status: research, Batch 4. No application code was changed to write this document.
Related docs: [02, mount vs hide and portals](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md) (this doc does not repeat them), [03, the open/closed state and draft state](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md), [01, composition and headless components](01-UI-ARCHITECTURE-FUNDAMENTALS.md), [07, forms inside dialogs](07-FORMS-AND-INTERACTION-STATES.md), [10, accessibility and performance](10-ACCESSIBILITY-AND-RENDERING-PERFORMANCE.md).

Glossary terms follow [RESEARCH_PLAN.md §4](RESEARCH_PLAN.md): an overlay is any UI layered above the page. "Mounted", "hidden" and "unmounted" mean what they mean there.

---

## Contents

1. Mental model
2. Overlay types: modal, drawer, sheet, popover, menu, toast, banner, command palette
3. Focus: trap, initial focus, restore
4. Keyboard: Esc and Tab
5. Scroll lock
6. Making the background inert
7. The native `<dialog>` element and `showModal()`
8. The `popover` attribute
9. Portals
10. Z-index scale
11. An overlay manager (stacking)
12. Preventing conflicting overlays
13. ARIA patterns: dialog and menu button (APG)
14. Comparison tables
15. In SATURN: useDialog, Modal, Drawer, ConfirmDialog, Toast, and the v1.7 inert background
16. Pitfalls checklist
17. Sources and verification

---

## 1. Mental model

An overlay is UI that sits above the page and claims some of the user's attention. Three things must be decided for every overlay:

- **Where it lives in the DOM and stacking order** (portal, top layer, z-index).
- **Who owns focus and the keyboard** while it is open, and where focus goes when it closes.
- **What the page behind it may still do** (scroll, click, be read by a screen reader).

```mermaid
flowchart TD
  A[Page state: open = true] --> B{Overlay kind}
  B -->|blocking decision| M[Modal: focus trap, background inert, Esc closes]
  B -->|side task| D[Drawer: same rules, anchored to an edge]
  B -->|anchored to a trigger| P[Popover / menu: light dismiss, no trap for menus]
  B -->|status message| T[Toast: no focus move, polite live region]
  M --> S[Overlay stack: only the top one reacts to Esc]
  D --> S
  P --> S
  S --> R[On close: restore focus to the opener, release scroll and inert]
```

Three rules follow:

1. **Opening an overlay is a focus transfer, and closing it must transfer focus back.** If you do not restore focus, a keyboard user lands at the top of the page after every dialog.
2. **Only one thing may own Esc at a time.** If two dialogs each listen on `document`, one Esc closes both.
3. **A blocking overlay makes the rest of the page inert, not just dimmed.** A dim scrim stops a mouse user, but not a screen reader user or a Tab key user.

The rest of this document explains how to get those three rules right, first with the platform (native `<dialog>`, `popover`, `inert`), then with React (portals, a stack), then how SATURN does it today.

---

## 2. Overlay types

| Type | Blocks the page? | Typical use | Focus on open | Esc | Example in SATURN |
|---|---|---|---|---|---|
| **Modal dialog** | Yes (inert background) | Confirm a destructive action, edit one record, add one record | Moves into the dialog | Closes | `Modal`, `ConfirmDialog`, `EditMemberModal`, `AddMemberModal` |
| **Alert dialog** | Yes | Urgent message that needs an answer (APG calls this `alertdialog`) | Moves to the least destructive button | Often disabled | Not a separate type yet; `ConfirmDialog` uses `role="dialog"` |
| **Drawer** (side sheet) | Yes in SATURN (modal) | Long edit or detail beside the list, keeps the list visible | Moves into the drawer | Closes | `Drawer` (usage not audited for this document) |
| **Bottom sheet** | Usually yes on mobile | Pick from options, short form on a phone | Moves into the sheet | Closes; also swipe | Not built |
| **Non-modal panel** | No | A filter panel the user can leave open while reading | Optional | Optional | Not built |
| **Popover** | No, light dismiss | Small details anchored to a button | Optional, to the first control | Closes | Not built as a shared primitive |
| **Menu** (menu button) | No | Row actions, "more" menu | Moves to the menu | Closes, returns focus to the button | Not built as a shared primitive |
| **Tooltip** | No | A short label for an icon | Never moves focus | Dismisses | Not built as a shared primitive |
| **Toast** | No | A result or an ambient notice | Never moves focus | Not applicable | `ToastProvider`, `useToast` |
| **Banner** | No | Page-wide status (offline) | Never | Not applicable | `layout/OfflineBanner.tsx` (a status region, not an overlay) |
| **Command palette** | Yes | Keyboard search and commands | Moves to the search field | Closes | `layout/CommandPalette.tsx` (uses `useDialog`) |
| **FAB** | No | One primary action that floats | Not applicable | Not applicable | `layout/SyncFab.tsx` (a trigger, not a container) |

Two decisions decide the type. **Does the user have to answer before continuing?** If yes, it is modal. **Is it anchored to a trigger and disposable?** If yes, it is a popover or menu. A drawer is a modal whose content is a side panel. The shape changes, the focus rules do not.

### 2.1 What "modal" means in the code

A modal in code means three things at once: the page behind is inert, focus is trapped, and Esc closes. The scrim (dimmed background) is only the picture. Code that adds a scrim without inert is a dialog that looks modal and is not.

---

## 3. Focus: trap, initial focus, restore

### 3.1 Initial focus

APG's dialog pattern says focus moves into the dialog on open. The choice of element depends on the content (see §13): usually the first focusable control, the least destructive action for a confirmation, or a static heading with `tabindex="-1"` for long content. The rule that matters most in React: **move focus once, on open.** A focus effect that depends on `onClose` or on the whole props object runs on every render and steals focus from a field the user is typing into.

### 3.2 The focus trap

A trap keeps Tab and Shift+Tab inside the dialog. Two strategies:

- **Manual trap:** on `keydown` for Tab, find the first and last focusable element, and wrap. This is what SATURN's `useDialog` does (§15). It must handle the case where focus is outside the dialog (wrap to the first element).
- **Inert trap:** mark everything outside the dialog `inert`. Focus cannot leave because the browser will not focus inert elements. This is stronger and needs less code, but it is only as good as the inert marking (§6).

Both are used in practice. The platform `<dialog>` with `showModal()` uses the inert approach for the rest of the document (§7), and a Tab wrap inside the dialog is still a good idea for elements that are not in the dialog's subtree.

### 3.3 Restore focus

On close, return focus to the element that opened the dialog, if it still exists. APG lists the exceptions: the opener was removed, or the workflow moves focus somewhere more useful (for example, to a newly added row). Store the opener at open time, not at close time: by the time the dialog closes, `document.activeElement` is inside the dialog.

```ts
// Store the opener when the dialog opens, restore it when it closes.
const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
// ... on close:
if (opener?.isConnected) opener.focus();
```

A subtle point: if the background is made inert before focus is restored, the opener cannot take focus. SATURN's `useDialog` releases the inert state first and then restores focus, for this reason (§15).

### 3.4 Focus when the trigger disappears

A common bug: the opener is a row action in a table. The row is removed by a refresh while the dialog is open, so restore does nothing and focus falls to `body`. The fix is to restore to the nearest stable element (the table heading or the page's `h1` with `tabindex="-1"`). SATURN does not have this fallback yet (§15.7).

---

## 4. Keyboard: Esc and Tab

| Key | Modal | Menu | Popover | Toast |
|---|---|---|---|---|
| Esc | Closes, returns focus | Closes, returns focus to the button | Closes | Dismisses (optional) |
| Tab | Stays inside (wrap) | Leaves the menu and closes (menu button pattern) | Moves to the next control in the popover | Not in the focus order unless it has an action |
| Enter / Space | Activates the focused control | Activates the menu item | Activates the control | Activates the action button |

### 4.1 Esc and the stack

Esc must close **one** overlay: the top one. The easiest bug is a `keydown` listener on `document` in each overlay. With two open dialogs, both listeners run, and both close. §11 shows the stack-based fix. The native `<dialog>` does this for you (§7).

### 4.2 Esc inside a form field

Some dialogs have a field with a clear button where Esc should clear the field, not close the dialog. Check `event.defaultPrevented` or the target before closing. Keep this in one place.

### 4.3 Tab wrap and the `FOCUSABLE` selector

The selector used to find focusable elements must exclude `disabled` controls and `tabindex="-1"` elements. It must not include `hidden` ones (`display: none` elements have no layout, so `focus()` silently fails). A shared selector that covers these cases is in `src/06/c-focus-trap.ts`, and the pure wrap rule in `nextTrapIndex` is unit-testable.

```ts
// src/06/c-focus-trap.ts (type-checked, §17)
export function nextTrapIndex(count: number, current: number, shiftKey: boolean): number | null {
  if (count === 0) return null;
  if (current === -1) return shiftKey ? count - 1 : 0;
  if (shiftKey && current === 0) return count - 1;
  if (!shiftKey && current === count - 1) return 0;
  return null;
}
```

The rule is pure, so it can be tested without a browser. The DOM wiring (reading `document.activeElement`, calling `focus()` and `preventDefault()`) is separate.

---

## 5. Scroll lock

While a modal is open, the page behind must not scroll. Techniques:

| Technique | How | Problem |
|---|---|---|
| `body { overflow: hidden }` | Set on open, restore the previous value on close | Layout shift when the scrollbar disappears; iOS Safari ignores it for some scroll containers |
| `overscroll-behavior: contain` on the panel | Stops scroll chaining from the panel to the page | Does not stop the page scrolling under the scrim |
| Fixed body with saved `scrollY` | `position: fixed; top: -scrollY` on open | More code; restore carefully |
| Native `<dialog>` with `showModal()` | The browser handles the top layer; the document still scrolls on some platforms | Check on iOS before relying on it |

The rule for nested overlays: **save the previous value, not `""`.** If a drawer opens over a modal and both set `overflow: hidden` and each restores `""`, the first close unlocks scroll while the other is still open. SATURN saves `previousOverflow` in each effect (§15.2), which is correct for stacking of the same shape but is not a counter. The `openDialogs` counter in `useDialog` handles the inert flag, not the overflow.

---

## 6. Making the background inert

`inert` is an HTML attribute. An inert subtree is not focusable, not clickable, hidden from the accessibility tree, and not searchable with find-in-page. It replaces the older pattern of `aria-hidden` plus a `tabindex` sweep.

APG's current guidance (fetched for this document, §17) says: `aria-modal="true"` tells assistive technology that the outside is inert, but it is only accurate when **application code really blocks all interaction** with the outside (for example with `inert`). If you only dim the page, do not claim it is modal.

```html
<!-- Background: inert. Dialog: outside the inert subtree. -->
<div id="root" inert>...the whole app...</div>
<div role="dialog" aria-modal="true" aria-labelledby="t">...</div>
```

Three practical rules:

1. **Portal the overlay outside the inert root.** If the dialog is inside `#root`, marking `#root` inert makes the dialog inert too. SATURN portals to `document.body` for this reason (§9, §15.5).
2. **Do not mark an overlay inert that must stay interactive.** Toasts are portaled to `body` and stay outside `#root`, so they keep working during a modal (v1.7 changelog says "Toasts stay clickable").
3. **React 18 does not know the `inert` prop.** Set it as an attribute (`setAttribute("inert", "")`). React 19 accepts `inert` as a boolean prop. This is a React-version fact; see [02 §5.5](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md) for `inert` as a visibility technique.

---

## 7. The native `<dialog>` element and `showModal()`

MDN (fetched for this document, §17) describes these behaviours of `<dialog>`:

- `showModal()` opens a modal dialog. `show()` opens a non-modal one. The `open` attribute creates a non-modal dialog and MDN does not recommend toggling it.
- A modal dialog is placed in the **top layer** when shown and removed when closed. The top layer is above all z-index stacking, so a `z-index` war cannot hide it.
- `::backdrop` styles the backdrop of a modal dialog.
- **Esc closes a modal dialog by default.** Esc fires a `cancel` event first. Calling `preventDefault()` on `cancel` stops the close.
- With several modal dialogs, Esc closes only the last one shown (browser behaviour, MDN).
- With `showModal()`, everything outside the dialog is made inert automatically, and the dialog is exposed with `aria-modal="true"`.
- Focus goes to the first focusable element inside. MDN recommends `autofocus` on the element the user will interact with first.
- Baseline "widely available" since March 2022 (MDN).

A minimal modal:

```html
<button id="open">Edit</button>
<dialog id="edit" aria-labelledby="edit-title">
  <h2 id="edit-title">Edit member</h2>
  <form method="dialog">
    <input name="name" autofocus />
    <button value="save">Save</button>
    <button value="cancel" formnovalidate>Cancel</button>
  </form>
</dialog>
```

```js
document.getElementById("open").addEventListener("click", () => {
  document.getElementById("edit").showModal();
});
```

### 7.1 Wrapping `<dialog>` in React

`<dialog>` is not a React-controlled element by default. The `open` attribute is the non-modal switch, so React code must call `showModal()` and `close()` from an effect, and listen for `cancel` to keep React state in sync. The type-checked wrapper is `src/06/a-native-dialog.tsx`:

```tsx
// src/06/a-native-dialog.tsx (type-checked, §17)
useEffect(() => {
  const dialog = ref.current;
  if (dialog === null) return;
  if (open && !dialog.open) dialog.showModal();
  if (!open && dialog.open) dialog.close();
}, [open]);

useEffect(() => {
  const dialog = ref.current;
  if (dialog === null) return;
  const handleCancel = (event: Event): void => {
    event.preventDefault();   // let React state decide
    onCloseRef.current();
  };
  dialog.addEventListener("cancel", handleCancel);
  return () => dialog.removeEventListener("cancel", handleCancel);
}, []);
```

Three details:

- `<dialog>` must be **always rendered** for the ref to exist. If you mount it only while open (`{open && <dialog>}`), the effect has no element to call `showModal()` on, and a `dialog` mounted with `open` set does not become modal. This conflicts with the "mount only while open" rule that SATURN uses for forms (§15.8). For a native dialog, keep the element mounted and let the children be conditional.
- `onClose` is read through a ref, so an inline arrow does not re-run the effect.
- The `close` event fires after the dialog closes by any route (Esc, `form method="dialog"`, `close()`). Syncing state from `close` is an alternative to `cancel`. Pick one source of truth.

### 7.2 Why teams still use custom modals

Native `<dialog>` solves focus, Esc, inert and the top layer in the browser. The reasons teams keep custom modals:

- Animation: enter and exit transitions are harder with `showModal()` (exit animations need `@starting-style` and `transition-behavior: allow-discrete`, and that is recent; check support before using it).
- Styling of the backdrop in older browsers.
- Existing focus-trap code that already works in the app.
- Portal control: `<dialog>` is in the top layer, not in the React portal target, which matters for styles inherited from `#root`.

These are reasons, not facts about SATURN. The native element is a valid Phase B option; §15 records what SATURN uses today.

---

## 8. The `popover` attribute

MDN (fetched for this document, §17) notes that a `<dialog>` can carry the `popover` attribute. The more general use is any element with `popover`:

- `popover="auto"` (the default when the attribute has no value): **light dismiss**. A click outside, or Esc, closes it. Opening one popover closes the others of the same kind.
- `popover="manual"`: no light dismiss. The code controls closing.
- Buttons control it with `popovertarget` (the id) and `popovertargetaction` (`show`, `hide`, `toggle`). In HTML, `command` and `commandfor` are the newer form (MDN's example uses them for `<dialog>`).
- Popovers are in the top layer, so they are not clipped by `overflow: hidden` ancestors. This is their main advantage over CSS-positioned dropdowns.

```html
<button popovertarget="filters">Filters</button>
<div id="filters" popover>
  <p>Filter controls</p>
</div>
```

Trade-offs to check before adopting:

- A popover is **not modal**. It does not inert the page and does not trap focus. Use it for menus and small panels, not for a confirmation.
- Positioning is still your job (CSS anchor positioning is newer; check Baseline status before relying on it).
- React integration: the attribute is not a React prop in React 18's types. Use a ref to call `showPopover()` and `hidePopover()`, or spread the attribute through a typed object. This document does not type-check a popover snippet (§17, unverified).

---

## 9. Portals

A portal renders children into a DOM node outside the component's parent element. React events still bubble through the React tree (a click in the portal reaches a parent `onClick` in React). MDN and react.dev describe this for `createPortal`; react.dev is cited in §17.

Why overlays use portals:

- **Stacking:** an ancestor with `transform`, `filter`, `overflow: hidden` or a `z-index` stacking context clips or traps a `position: fixed` child. Portaling to `document.body` escapes it.
- **Inert:** the overlay can sit outside an inert root (§6).
- **Layout:** a dialog does not inherit a table cell's width.

What a portal does not do: it does not change focus order rules (the DOM order of the portal target decides Tab order), and it does not change the accessibility tree beyond placement. The `aria-modal` and `role="dialog"` still decide what is announced.

Portal target: `document.body` works for a single app. Nested apps or a shadow root need a dedicated container. SATURN uses `document.body` in `Modal`, `Drawer` and `Toast`.

---

## 10. Z-index scale

A z-index is a number inside a stacking context. Two rules keep it sane:

1. Use a **named scale**, not ad hoc numbers.
2. Put overlays in the **same** stacking context (a body-level portal), so the scale is global.

A scale for a console like SATURN:

| Token | Value | Use |
|---|---|---|
| `base` | 0 | Page content |
| `sticky` | 10 | Sticky table headers, sticky top bar |
| `dropdown` | 20 | Menus and popovers inside the page |
| `sideNav` | 30 | Off-canvas navigation on mobile |
| `overlay` | 40 | Scrims (dialog and drawer backgrounds) |
| `modal` | 50 | Dialogs and drawers |
| `toast` | 60 | Toasts (above a modal, so the user sees a result) |
| `palette` | 70 | Command palette (above everything except debug) |

SATURN today uses `z-50` for `Modal`, `Drawer` and the toast container (checked in `components/ui/Modal.tsx`, `Drawer.tsx`, `Toast.tsx`). Toast and dialog share a number, so their order depends on DOM order: the toast container is portaled after the dialog only if it was mounted later. This is a real risk; see §15.6.

A z-index is not a substitute for the top layer. If you can use `<dialog>` or `popover`, the browser's top layer removes the need for a large number.

---

## 11. An overlay manager (stacking)

When more than one overlay can be open, one module must know the order. Options:

| Option | Knows the order? | Esc to top only? | Cost |
|---|---|---|---|
| Each overlay on `document` | No | No | None, but buggy with nesting |
| Native `<dialog>` (`showModal`) | Yes (top layer, browser) | Yes (browser) | Lowest; limited styling control |
| A module-level stack | Yes | Yes (one handler) | Small; must handle unmounts |
| A Context provider with a reducer | Yes | Yes | More code; re-renders consumers on change |
| An external store (`useSyncExternalStore`) | Yes | Yes | Small; overkill unless many consumers |

The stack in `src/06/b-overlay-stack.ts` is module-level and framework-free. An overlay pushes itself on open and pops on close. One document-level handler dismisses the top entry only:

```ts
// src/06/b-overlay-stack.ts (type-checked, §17)
export function installEscapeHandler(target: Document): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    const top = stack[stack.length - 1];
    if (top === undefined) return;
    event.preventDefault();
    top.onDismiss();
  };
  target.addEventListener("keydown", onKeyDown);
  return () => target.removeEventListener("keydown", onKeyDown);
}
```

A React hook that uses it (not in the snippet folder; shown for shape):

```tsx
function useOverlay(open: boolean, onDismiss: () => void): void {
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  useEffect(() => {
    if (!open) return;
    const id = pushOverlay(() => dismissRef.current());
    return () => popOverlay(id);
  }, [open]);
}
```

Notes:

- **StrictMode** (React 18 dev) mounts, unmounts and mounts effects again. The push/pop pair is balanced, so that is safe. A counter that only increments would not be.
- **Two overlays opened in the same tick** keep their push order, because effects run in order.
- A stack does not stop a lower overlay from keeping its own focus trap. Pair it with the focus rule: only the top overlay traps focus. That needs `isTopOverlay(id)` in the trap handler (the helper exists in `b-overlay-stack.ts`).

---

## 12. Preventing conflicting overlays

Conflicts happen in four forms. Each has a rule.

| Conflict | Example | Rule |
|---|---|---|
| **Two modals at once** | A confirm opens on top of an edit dialog | Allowed only through the stack; the top one handles Esc and focus |
| **Modal opens a toast that needs a click** | Toast action button is inside an inert root | Portal the toast outside the inert root; it stays clickable |
| **Two overlays of the same kind** | Two "more" menus open | Open one, close the other on open (the stack or a shared "active menu" state) |
| **Overlay opened by a keyboard shortcut during another** | ⌘K while a dialog is open | Decide: ignore it, or close the dialog first. Do not stack two focus traps |

Two state-level rules that prevent most of the trouble:

1. **Opening a second overlay should be a state transition in one place.** For example, `overlay: "none" | "edit" | "confirm"` in one reducer rather than two booleans. Booleans can be both `true` at once; a union cannot (this is the argument in [03 §4](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md)). A union works for the simple case where a second modal never sits on the first.
2. **Close, then open** when the second overlay replaces the first (the confirm replaces the edit form). Opening the confirm while the edit form is still open keeps the edit form's draft, which may be what you want, but then the stack must handle it.

The rule of thumb: if the second overlay is an answer to a question the first one asked, the first should close. If the second is a side check on the first's content, stack them.

---

## 13. ARIA patterns: dialog and menu button (APG)

The WAI-ARIA Authoring Practices Guide (APG) is the reference for keyboard and ARIA behaviour. Two patterns matter here. Both were fetched or are cited from the APG pages as listed in §17. The dialog page was fetched for this document; the menu-button page is cited from knowledge and marked unverified.

### 13.1 Dialog (modal) pattern

From the APG dialog page (fetched):

- **Initial focus:** inside the dialog. Usually the first focusable element. For a destructive action, the least destructive button. For large content, a static element with `tabindex="-1"` at the top.
- **Tab and Shift+Tab:** cycle within the dialog; focus cannot leave without closing it.
- **Esc:** closes the dialog.
- **Focus return:** to the element that opened the dialog, unless it no longer exists or a better target exists.
- **Required:** `role="dialog"`, `aria-modal="true"`, and an accessible name (`aria-labelledby` pointing to a visible title, or `aria-label`).
- **Optional:** `aria-describedby`, omitted when the content has structure such as lists or several paragraphs.
- **Background:** APG says `aria-modal` replaces `aria-hidden` for the outside, and that `aria-modal` should be set only when interaction outside is really blocked. Legacy implementations set `aria-hidden="true"` on siblings and keep the dialog out of any `aria-hidden` ancestor.
- **A visible close button** with role `button` is recommended in the dialog.

SATURN's `Modal` sets `role="dialog"`, `aria-modal="true"` and `aria-label={title}`. Using `aria-label` is allowed; APG prefers a visible title referenced by `aria-labelledby`. `Modal` renders the title as an `h2` but does not link it. That is a small, correct-to-fix gap (§15.9).

### 13.2 Alert dialog

APG also has an alert dialog (`role="alertdialog"`) for a message that needs a response. It shares the dialog rules and needs a description. SATURN's `ConfirmDialog` is a confirmation, so it arguably should be `alertdialog` with `aria-describedby` pointing at its body. This is a proposal, not a current fact (§15.9).

### 13.3 Menu button (disclosure menu)

From the APG menu-button pattern (cited, unverified in this session; check the APG page before relying on the details):

- A button with `aria-haspopup="menu"` and `aria-expanded` opens a menu.
- Enter, Space or Down Arrow on the button opens the menu and moves focus to the first item.
- Arrow keys move between items; Home and End jump to the ends; typing a letter moves to an item starting with it.
- Esc closes the menu and returns focus to the button.
- Tab closes the menu and moves focus on (a menu is not a trap).
- Items use `role="menuitem"` inside `role="menu"`.

A menu is not a dialog. It does not inert the page and does not trap Tab. Using `role="dialog"` for a menu, or `role="menu"` for a form with inputs, is the usual mistake.

### 13.4 Tooltips and popovers

APG's tooltip pattern (cited, unverified here): a tooltip is shown on hover and focus, dismissed with Esc, and does not hold focus. Its content must not be interactive; if it has buttons, it is a popover, not a tooltip.

---

## 14. Comparison tables

### 14.1 Building an overlay

| Approach | Focus trap | Esc | Inert background | Top layer | Effort |
|---|---|---|---|---|---|
| Native `<dialog>` + `showModal()` | Built in | Built in (cancel event) | Built in | Yes | Low; styling and enter/exit animation need care |
| Custom modal + `useDialog` (SATURN) | Manual (Tab wrap) | Document listener | Manual (`inert` attribute on root) | No (z-index) | Medium; owned code |
| Radix Dialog / Headless UI Dialog | Built in | Built in | Built in | Portal-based | Dependency; not used in SATURN (see [01](01-UI-ARCHITECTURE-FUNDAMENTALS.md)) |
| Popover (`popover` attribute) | No (not modal) | Built in (auto) | No | Yes | Low for menus; positioning is yours |

Radix and Headless UI are mentioned as options only. Their behaviour is not verified in this document, and no new library is added by this research (RESEARCH_PLAN §2, owner decision 2).

### 14.2 Overlay kinds and their rules

| Kind | Inert page | Trap Tab | Esc | Return focus | Portal |
|---|---|---|---|---|---|
| Modal | Yes | Yes | Closes | Yes | Yes |
| Drawer | Yes (SATURN) | Yes | Closes | Yes | Yes |
| Menu | No | No | Closes | Yes (to button) | Optional |
| Popover (auto) | No | No | Closes | Optional | Optional (top layer) |
| Toast | No | No | Optional | No | Yes |

---

## 15. In SATURN

All paths are under `saturn/apps/web/src/`. The description below reflects the files as read for this document. Nothing was run.

### 15.1 `components/ui/useDialog.ts`: the shared behaviour

`useDialog(open, onClose, panelRef, initialFocusRef)` is the one place where the modal rules live. While `open` is true, its effect:

1. Records the element that had focus (`opener`).
2. Increments a module-level counter `openDialogs` and sets `inert` on `#root` (`setBackgroundInert(true)`).
3. Focuses `initialFocusRef` (the close button in `Modal` and `Drawer`).
4. Sets `document.body.style.overflow = "hidden"` and saves the previous value.
5. Adds a `keydown` listener on `document`: Esc calls `onCloseRef.current()`; Tab and Shift+Tab wrap inside `panelRef` using a `FOCUSABLE` selector.
6. On cleanup: removes the listener, restores `overflow`, decrements the counter, releases `inert` when the counter reaches zero, and then focuses `opener` if it is still connected.

Good choices in this code:

- `onClose` is read through `onCloseRef`, so inline arrows do not restart the effect (a React state bug otherwise: focus would be restored and re-taken on every parent render).
- Inert is released before focus is restored, so the opener can take focus.
- The inert change is reference-counted, so a second dialog does not release the background while the first is still open.

Gaps against the rules in §3–§12:

- **Esc is not stacked.** Every open `useDialog` registers its own `document` listener. With two open dialogs, one Esc calls both `onClose` functions. This follows from the code and is not run here (§17).
- **Tab wrap is not stacked.** Two open dialogs both run the wrap rule. The inner handler and the outer handler each call `preventDefault()` and `focus()` on their own panel. The result depends on listener order. Unverified in a browser.
- **Overflow is saved per instance, not counted.** It is correct when the dialogs close in reverse order (each restores what it saved). A non-LIFO close can restore an incorrect value. Unlikely in practice, but not guaranteed.
- **Focus restore has no fallback** when the opener is gone (§3.4).
- **`useDialog` is also used by `CommandPalette`** with `open` always `true` (assumed to mount only while open; not checked). The palette and a dialog opened from it would both be active, and the same Esc issue applies.

### 15.2 `components/ui/Modal.tsx`

- Props: `open`, `onClose`, `title`, `children`, `footer`.
- Calls `useDialog` on every render (hooks cannot be conditional), then returns `null` when `!open`. The effect still runs with `open=false` and does nothing, so the cost is small.
- Renders through `createPortal(..., document.body)`.
- Scrim: `div.absolute.inset-0.bg-ink-900/70` with `aria-hidden` and an `onClick` that calls `onClose`. A click outside closes; there is no keyboard equivalent except Esc, which is fine.
- Panel: `role="dialog"`, `aria-modal="true"`, `aria-label={title}`, `z-50` on the wrapper.
- Close button: `IconButton` with `aria-label` from `t("action.close")` and `ref={closeRef}`, which is the initial focus target.
- Title is an `h2`, not linked to the dialog with `aria-labelledby` (§13.1).

### 15.3 `components/ui/Drawer.tsx`

Same rules as `Modal`. Differences:

- Anchored with `absolute inset-y-0 end-0` (logical properties: left in RTL, right in LTR). This matches the RTL rule in the i18n section of the project guide.
- `max-w-md` panel, scrollable body (`overflow-y-auto`), optional footer with a top border.
- Uses the same `useDialog`, so the same stacking gaps apply.

### 15.4 `components/ui/ConfirmDialog.tsx`

A thin wrapper around `Modal`:

- Footer: a ghost "cancel" button and a `variant="danger"` confirm button with `loading`.
- The v1.7 changelog says the danger variants were added to `Button` and used in the confirm dialog, which matches this file.
- Initial focus is the close icon (from `Modal`), not the least destructive button. APG suggests the least destructive action for irreversible actions (§13.1). A proposal, not a bug in the current behaviour.
- `ConfirmDialog` renders `role="dialog"`. APG's alert dialog is `alertdialog` (§13.2).

### 15.5 `components/ui/Toast.tsx`

- `ToastProvider` wraps the app (where it is mounted was not checked for this document). It renders its children, then a portal to `document.body` with `role="status"` and `aria-live="polite"`.
- Container: `pointer-events-none fixed inset-x-0 bottom-4 z-50`. Each toast has `pointer-events-auto`, so the empty space does not block clicks but the toasts do. This is the v1.7 "toasts stay clickable" fix.
- Because the portal is outside `#root`, toasts are not inert during a modal.
- `showToast(variant, message, { ambient?, action? })`:
  - Max four visible (`MAX_VISIBLE`); the oldest is dropped.
  - The same message and variant are not added twice.
  - Errors and toasts with an action stay 8 seconds; others 4 seconds.
  - `ambient: true` marks a notice about something that happened elsewhere. It does not count as the user's own result.
- `resultToastShownSince(since)` lets an automatic confirmation stay quiet when a result toast was already shown (used by `components/ActionToastNotifier.tsx`).
- The toast's action button calls `action.onClick()` and then dismisses.
- Accessibility: a polite live region. The message is announced without moving focus. Action buttons are reachable with Tab, but the container is not inserted into the focus order specially, so a keyboard user must Tab to reach a toast action (it is in DOM order at the end of the body).
- Timer: `window.setTimeout(() => dismiss(id), ...)` is not cleared when a toast is dismissed early by the close button. The later call filters a missing id and does nothing, so it is harmless, but it keeps a timer alive for up to 8 seconds per toast. Minor (§15.10).

### 15.6 Z-index in SATURN

Checked by reading the components: `Modal`, `Drawer` and the toast container are all `z-50`. A toast and a dialog are therefore in the same stacking level. The toast container is portaled after `#root`'s children are rendered, so it is later in `body` and usually wins. This depends on mount order and is not written down anywhere. The proposal is the named scale in §10, with toast above modal.

### 15.7 Focus restore in SATURN

`useDialog` restores focus to the opener. Typical SATURN openers are buttons in a page header or a row action. If the row is removed during the dialog (a list refresh replaces rows), the opener is disconnected and focus is not restored. No fallback exists. This is an unverified risk: it follows from the code, and no test was found for it (`components/ui/Modal.test.tsx` tests inert and restore on a simple case).

### 15.8 Mount rules for dialogs with forms

Dialogs that hold forms mount only while open. In v1.7 the changelog lists: add member, edit member, add account, new product, edit product and create store. The pattern is in `pages/users/UsersPage.tsx` (`{adding ? <AddMemberModal open .../> : null}`) and `pages/users/EditMemberModal.tsx` (keyed by member). The form state therefore starts fresh each time, which matches §11 of [03](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md) and the mount-vs-hide analysis in [02 §2](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md). The Modal itself still runs `useDialog` on every render, so the focus and inert effects run only for mounted dialogs, which is the intended lifecycle.

Consequence for native `<dialog>` (§7.1): a native dialog must stay mounted to be shown, so the "mount only while open" rule does not carry over unchanged.

### 15.9 Gaps against APG (for Phase B)

| Item | Current | APG or §13 expectation | Proposal |
|---|---|---|---|
| Dialog name | `aria-label={title}` | Visible title with `aria-labelledby` | Give the `h2` an id and link it |
| Confirm role | `role="dialog"` | `alertdialog` with a description | `role="alertdialog"`, `aria-describedby` the body |
| Confirm initial focus | Close icon | Least destructive action | Focus the cancel button for irreversible actions |
| Esc with nested overlays | Every listener fires | Only the top closes | Stack (§11) |
| Tab wrap with nested overlays | Every listener wraps | Only the top wraps | Stack (§11) |
| Focus restore with removed opener | None | Fallback target | Heading fallback |

### 15.10 Smaller points

- `ToastProvider` clears no timers on early dismiss (§15.5).
- The command palette calls `useDialog(true, ...)` and so is active only while mounted. Mount-only-while-open is correct for it.
- `Modal` and `Drawer` have no `onEscapeKeyDown`-style escape hatch, so a dialog with unsaved changes (§ [07](07-FORMS-AND-INTERACTION-STATES.md)) cannot prevent Esc from closing it. That is the right default until the form has an unsaved-changes rule.
- There is no overlay manager in the codebase (`grep` for a stack or a context of overlays found none in `components/ui`; this is a search result, not a full audit).

---

## 16. Pitfalls checklist

- [ ] The overlay sets focus on open once, not on every render.
- [ ] Focus is restored on close, to an element that still exists, with a fallback.
- [ ] Focus is restored after the background is released from inert.
- [ ] Only the top overlay handles Esc.
- [ ] `aria-modal="true"` is used only when the outside really is inert.
- [ ] The overlay is portaled outside any inert root.
- [ ] Scroll lock restores the previous value and survives nesting.
- [ ] `onClose` is read through a ref when the effect should not restart.
- [ ] A native `<dialog>` stays mounted, and its `cancel` event is handled.
- [ ] Toasts stay interactive during a modal (outside the inert root).
- [ ] The z-index of overlays comes from one named scale.
- [ ] A menu is not given `role="dialog"`, and a dialog is not given `role="menu"`.
- [ ] Timers that outlive their overlay are cleared.
- [ ] A dialog with unsaved changes says so before closing (see [07](07-FORMS-AND-INTERACTION-STATES.md)).
- [ ] An overlay is never the only place a required action is available (keyboard and screen reader paths).

---

## 17. Sources and verification

### 17.1 Fetched for this document (official pages, 3 in total)

| Source | URL | Used for | Status |
|---|---|---|---|
| W3C WAI APG, Dialog (Modal) | https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/ | Initial focus, Tab wrap, Esc, focus return, required ARIA, `aria-modal` and inert | Fetched; summarised by a model (WebFetch), checked against the page's stated rules |
| MDN, `<dialog>` element | https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/dialog | `showModal()` vs `show()`, top layer, `::backdrop`, Esc and `cancel`, focus, inert, `popover` mention, Baseline | Fetched; summarised by a model |
| react.dev, `useActionState` | https://react.dev/reference/react/useActionState | Not used in this document (form doc 07 only) | Fetched for doc 07 |

### 17.2 Cited from knowledge, not fetched in this session (unverified)

- APG menu-button pattern keys (§13.3) and APG tooltip pattern (§13.4). Check https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/ and `/tooltip/` before relying on exact key names.
- react.dev `createPortal` behaviour for event bubbling (§9). Listed in the SOURCE_REGISTER as read by doc 02's author; not re-fetched here.
- Baseline and browser support dates beyond the MDN statement (§7).
- Exit animations with `@starting-style` and `transition-behavior` (§7.2). Not verified for browser support.
- CSS anchor positioning status (§8). Not verified.
- Radix and Headless UI behaviour (§14.1). Not verified here; only cited as options.

### 17.3 Type-checked code

All code blocks labelled "type-checked" were compiled with `tsc` from SATURN's `apps/web` installation (TypeScript 5.9.3, `@types/react` 18.3.31), using the SATURN strict options from `saturn/tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax`, `isolatedModules`. Files were compiled from a scratch folder, not from `apps/web/src`:

- `src/06/a-native-dialog.tsx`
- `src/06/b-overlay-stack.ts`
- `src/06/c-focus-trap.ts`

Result: zero errors (see the scratch folder `/private/tmp/claude-502/s/616130458840/scratchpad/doc06-07/`). Type-checking proves the types, not the behaviour. The behaviour claims (focus, Esc, inert) were not run in a browser.

The snippet in §11 (`useOverlay` hook) and the popover snippet in §8 were not type-checked as separate files; they are shape examples.

### 17.4 Not verified

- No browser test of any SATURN dialog was run. Nested Esc and Tab behaviour in §15.1 is read from the code.
- The `Modal.test.tsx` cases were read by grep only.
- `validateDetails` in `member-form` was not read for this document.

---

## Appendix: Quick decision guide

- Need a blocking answer? Use a **modal** (native `<dialog>` if you can keep it mounted; otherwise `useDialog`-style code with the stack from §11).
- Side panel that the user edits? Use a **drawer** with the same rules.
- Small anchored details? Use a **popover** (`popover="auto"`), not a modal.
- Row or "more" actions? Use a **menu button** (APG pattern), not a dialog.
- A notice about a result? Use a **toast** in a polite live region. Never move focus.
- Two overlays open? One stack decides who handles Esc and Tab.
- Background must not be clickable? Make it `inert`, and portal the overlay outside it.
