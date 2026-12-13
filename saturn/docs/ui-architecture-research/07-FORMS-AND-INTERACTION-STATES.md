# 07. Forms and Interaction States

Status: research, Batch 4. No application code was changed to write this document.
Related docs: [03, UI state, machines and the multi-step form](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md) (the state model and the wizard in §7 there are not repeated), [02, mount vs hide and `key` resets](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md), [06, forms inside dialogs](06-MODALS-DRAWERS-AND-OVERLAY-MANAGEMENT.md), [01, controlled and uncontrolled components](01-UI-ARCHITECTURE-FUNDAMENTALS.md), [09, schema-driven forms and Zod](09-DYNAMIC-AND-SERVER-DRIVEN-UI.md), [10, accessible errors](10-ACCESSIBILITY-AND-RENDERING-PERFORMANCE.md).

Glossary terms follow [RESEARCH_PLAN.md §4](RESEARCH_PLAN.md). "Mounted" means the component is in the React tree and its state exists. "Unmounted" means its state is gone.

---

## Contents

1. Mental model: what a form owns
2. Controlled and uncontrolled inputs
3. Field state: value, error, touched, dirty, submitted
4. Validation: when, where, and what to show
5. Conditional and dependent fields
6. Multi-step forms (pointer to doc 03)
7. Async validation and races
8. Unsaved-changes warnings: `useBlocker`, `beforeunload`
9. Disabled vs read-only
10. Reset and `key`
11. Submission: pending, retry, idempotency
12. Form libraries: React Hook Form, Formik, native actions
13. React 19 `useActionState` and `useFormStatus` (19 only)
14. Comparison tables
15. In SATURN: `order-draft.ts`, `NewOrderPage.tsx`, `UsersPage.tsx` (`AddMemberModal`), `EditMemberModal.tsx`
16. Pitfalls checklist
17. Sources and verification

---

## 1. Mental model: what a form owns

A form is a small state machine with a lot of data. It owns:

- **Values**: what the user typed, as strings, before any parsing.
- **Field state**: whether a field has an error, whether the user has left it (touched), and whether the value differs from the starting value (dirty).
- **Submission state**: idle, submitting, succeeded, failed. Only the last two are server results.
- **Server-side errors**: a 4xx or 5xx response that a field validator could not predict.

```mermaid
flowchart LR
  U[User types] --> V[Values: strings]
  V --> D[Derived: errors = validate values]
  V --> T[Touched: set on blur or submit]
  V --> Y[Dirty: values differ from initial]
  D --> SHOW{show error?}
  T --> SHOW
  SHOW -->|yes| UI[Field error text]
  S[Submit] --> SUB{errors empty?}
  SUB -->|no| T
  SUB -->|yes| API[Request]
  API -->|ok| DONE[Close or navigate]
  API -->|4xx/5xx| SERR[Server error shown once]
```

Two rules follow:

1. **Store the values; derive the errors.** The error for a field is a function of the values. Storing it as state adds a second source of truth that can drift. SATURN does this right in `validateOrderDraft` and `validateInvite`; §15 shows where a few effects or state copies make it harder.
2. **Show an error only after the user had a chance to act.** "Touched" (left the field) or "submitted" (pressed the button) is the gate. Showing "required" on an empty form before any interaction is noise.

---

## 2. Controlled and uncontrolled inputs

| | Controlled | Uncontrolled |
|---|---|---|
| Source of truth | React state | The DOM |
| Read the value | `value` from state | A ref, or `FormData` on submit |
| Reset | Set state | Call `form.reset()` or change `key` |
| Validation on every key | Easy | Needs an event handler anyway |
| Cost | A re-render per change (per field's parent) | None per keystroke |
| Good for | Dependent fields, live validation, formatted input | Simple forms read once on submit |

React documentation (cited in [01](01-UI-ARCHITECTURE-FUNDAMENTALS.md)) describes a controlled input as one whose `value` prop is always set from state. Uncontrolled means the DOM keeps the value and React reads it through a ref or on submit. A `defaultValue` makes an input uncontrolled.

SATURN's forms are controlled: `value={values.email}` with `onChange` that updates state. That is correct for live validation and for the dependent-field logic in §5.

A mixed form is a bug magnet. React warns when an input switches from controlled to uncontrolled (a `value` that becomes `undefined`). Keep `value` always a string (`""`, not `undefined`) for controlled text inputs.

```tsx
// Controlled text input: value is always a string.
const [email, setEmail] = useState(""); // not useState<string | undefined>()
<input value={email} onChange={(event) => setEmail(event.target.value)} />
```

---

## 3. Field state: value, error, touched, dirty, submitted

Five pieces of state describe a field's situation. Keep them separate:

| Name | Type | Set when | Used for |
|---|---|---|---|
| `value` | string | Each change | The data |
| `error` | derived | Computed from `value` | Message text |
| `touched` | boolean (per field) | Blur (or submit) | Show error after leaving |
| `dirty` | derived | `value !== initialValue` | Save button, unsaved-changes warning |
| `submitted` | boolean (per form) | First submit attempt | Show all errors at once |

A common shape:

```ts
type Field = "fullName" | "email";
type Touched = Partial<Record<Field, boolean>>;

const errors = validate(values);            // derived each render (cheap for small forms)
const dirty = values.fullName !== initial.fullName || values.email !== initial.email;
const showError = (field: Field) => (touched[field] || submitted) && errors[field] !== undefined;
```

`dirty` against a full object compare (`JSON.stringify` or a field-by-field check) is fine for a few fields. For big forms, compare per field, or keep a `Set` of changed names.

The v1.7 change in SATURN mounts dialog forms only while open (§15.4). That makes "initial value" simple: it is the value passed in when the component mounts.

---

## 4. Validation: when, where, and what to show

### 4.1 Three moments

| Moment | Use it for | Example |
|---|---|---|
| On change | Format (strip spaces, uppercase), limit length | Phone digits only |
| On blur | Show "required" or "invalid" after the user leaves | Email format |
| On submit | Final check, focus the first invalid field | All required fields |

Validate on change only after the field has been touched once. Before that, the user is typing and an error flashes on every keystroke.

### 4.2 Sync validation

A pure function from values to errors. It runs in render (derived) or in the submit handler. Keep it pure so it can be unit-tested without a DOM (SATURN's `validateOrderDraft` is an example; §15.1).

```ts
type Errors = Partial<Record<"email" | "fullName", "required" | "invalid">>;

export function validateProfile(values: { email: string; fullName: string }): Errors {
  const errors: Errors = {};
  if (values.email.trim() === "") errors.email = "required";
  else if (!values.email.includes("@")) errors.email = "invalid";
  return errors;
}
```

Errors as codes (`"required"`, `"invalid"`) and translation at render time keep the logic language-neutral. SATURN does this too (`errors.email === "invalid" ? "users.form.emailInvalid" : ...`).

### 4.3 Where the error text goes

Associate the message with the field so screen readers announce it: `aria-invalid` on the input, and `aria-describedby` pointing at the message id, or a visible `role="alert"` for submit-time errors. Focus the first invalid field on submit. [10](10-ACCESSIBILITY-AND-RENDERING-PERFORMANCE.md) covers the live-region details.

SATURN's `Input` component takes an `error` prop (`EditMemberModal` passes `error={...}` and a `hint`). The exact `aria-describedby` wiring inside `Input` was not checked for this document.

### 4.4 Server errors

Some errors only the server knows (a duplicate email, a stock check). Show them once at form level, near the submit button, and clear them when the user edits. SATURN clears `serverError` in `update()` (`NewOrderPage.tsx`) and in `EditMemberModal` only on the next submit. Pick one rule and write it down.

---

## 5. Conditional and dependent fields

- **Conditional field:** shown or hidden by a value (for example "company name" when the customer type is "business"). Decide whether the hidden field's value is kept or cleared when hidden. Keeping it can submit data the user cannot see; clearing it loses input if the user switches back. Either is valid; pick one and test it.
- **Dependent field:** its options or validity depend on another field (a governorate decides the city list; a product decides the variant list). Reset the dependent field when its parent changes, in the event handler that changes the parent, not in an effect.

```tsx
// Reset the dependent field in the handler that changes the parent.
function onProductChange(nextProductId: string): void {
  setProductId(nextProductId);
  setVariantId(""); // dependent value cleared in the same update
}
```

An effect that does this (`useEffect(() => setVariantId(""), [productId])`) runs after render, so the first render shows a stale variant and an extra render happens. The react.dev page "You Might Not Need an Effect" (cited in [02](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md)) makes the same point. The key-based reset in §10 is the other option when the whole subtree should reset.

- **Dynamic lists** (order lines, add/remove rows): give each row a stable id, not the array index, so removing row 2 does not move the state of row 3 into row 2. This is the `key` rule from [02 §3](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md).

---

## 6. Multi-step forms

The state model for a wizard (steps, back, retry, cancel, a discriminated union, a reducer, and an XState version) is in [03 §7](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md). This document does not repeat it.

Form-specific points that doc 03 does not cover:

- **Keep values across steps in one object**, not one `useState` per step. Each step reads and writes its own slice. Going back must not clear the values.
- **Validate per step on "next"**, not on the whole form. Only the current step's fields are checked.
- **The URL can hold the step** (`?step=review`) so refresh and back-button work. Doc [05](05-ROUTING-AND-NAVIGATION-ARCHITECTURE.md) covers URL state. The draft values still live in memory, so a refresh loses them unless they are stored (session storage) and the unsaved-changes rule in §8 applies.

A minimal reducer for the data flow (type-checked, `src/07/d-multistep.ts`):

```ts
// src/07/d-multistep.ts (type-checked, §17)
export function wizardReducer(state: WizardState, event: WizardEvent): WizardState {
  switch (state.step) {
    case "details":
      if (event.type === "NEXT_TO_REVIEW") return { step: "review", data: { name: state.data.name, email: event.email } };
      return state;
    case "review":
      if (event.type === "BACK") return { step: "details", data: { name: state.data.name } };
      if (event.type === "SUBMIT") return { step: "submitting", data: state.data };
      return state;
    // ... submitting, failed, done: see the file
  }
}
```

---

## 7. Async validation and races

Some checks need the server: "this email is already a member", "this order number exists". Rules:

1. **Debounce** the request (wait for the user to pause, 300 to 500 ms is common; a choice, not a standard).
2. **Cancel or ignore stale responses.** A response for "ali" arriving after "alice" must not set the error for "alice". Use `AbortController` in the request, or compare the value the response is for with the current value.
3. **Do not block submit on a pending check forever.** Either disable submit while checking, or let the server's own check be the authority (SATURN's pattern: "The API stays authoritative", `order-draft.ts` comment).
4. **Show "checking" as a state**, not as an error. A field has `idle | checking | ok | taken`.

A pattern with `AbortController` in an effect (type-checking was not run for this sketch; §17):

```tsx
// Shape only: not type-checked.
useEffect(() => {
  if (email.trim() === "") return;
  const controller = new AbortController();
  const timer = window.setTimeout(() => {
    fetch(`/v1/check-email?email=${encodeURIComponent(email)}`, { signal: controller.signal })
      .then((response) => response.json())
      .then((body: { taken: boolean }) => setTaken(body.taken))
      .catch(() => { /* aborted or offline: keep the last known state */ });
  }, 400);
  return () => {
    window.clearTimeout(timer);
    controller.abort();
  };
}, [email]);
```

Two points: the cleanup aborts the old request, and the `catch` ignores the abort error. Setting state after an abort is the race bug.

With TanStack Query (SATURN uses it for server state), the same thing is `useQuery` with `enabled` and a debounced key. The cache and cancellation are handled by the library. That keeps the form's own state to the value and the taken/not-taken result.

---

## 8. Unsaved-changes warnings

Three cases, three tools:

| Case | Tool | Covers |
|---|---|---|
| Reload, close tab, type a new address | `beforeunload` on `window` | Browser-level leaving |
| In-app navigation (link, back button, route change) | Router blocker (`useBlocker` in React Router data routers) | Client-side routes |
| Closing a dialog or drawer with Esc or the scrim | Your own close handler (`onClose` checks `dirty`) | Overlay closing |

### 8.1 `beforeunload`

Browsers show a generic prompt only when the page calls `preventDefault()` on `beforeunload` (and, in some browsers, sets `returnValue`). Custom text is ignored by modern browsers. The page must have had user interaction first in some browsers. The hook in `src/07/b-unsaved-guard.ts` (type-checked):

```ts
// src/07/b-unsaved-guard.ts (type-checked, §17)
export function useBeforeUnloadWarning(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);
}
```

The listener is added only while dirty, so a clean page does not prompt.

### 8.2 `useBlocker` in React Router

The router must be a **data router** (`createBrowserRouter`, `createMemoryRouter`) for `useBlocker` to work. SATURN uses `createBrowserRouter` (project guide, `apps/web/src/app/router.tsx`), so the API is available. The React Router version installed in `apps/web` is 7.18.5 for `react-router-dom` (checked in `node_modules`). The hook takes a predicate and returns a blocker with `state` (`"unblocked" | "blocked" | "proceeding"`), `proceed()` and `reset()`.

The type-checked hook in `src/07/c-router-blocker.tsx`:

```tsx
// src/07/c-router-blocker.tsx (type-checked, §17)
export function useUnsavedChangesBlocker(dirty: boolean): void {
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    dirty && currentLocation.pathname !== nextLocation.pathname,
  );

  useEffect(() => {
    if (blocker.state !== "blocked") return;
    const leave = window.confirm("Discard unsaved changes?");
    if (leave) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
}
```

Notes:

- `window.confirm` is a simple placeholder. A real app uses its own dialog (a modal from [06](06-MODALS-DRAWERS-AND-OVERLAY-MANAGEMENT.md)) with localized text; the call to `proceed()` and `reset()` stays the same.
- The predicate compares pathnames, so a search-param change on the same page does not block.
- The hook is not used anywhere in SATURN (§15.6).
- Behaviour was not run in a browser. The type-check proves the signature, not the prompt.

### 8.3 Overlay closes

A modal with a dirty form should not close silently on Esc, scrim click or the close icon. The pattern: `onClose` checks `dirty`, and if dirty, opens a confirm. Doc [06 §12](06-MODALS-DRAWERS-AND-OVERLAY-MANAGEMENT.md) covers opening a second overlay on top.

```tsx
// Shape only: not type-checked.
const requestClose = () => {
  if (dirty) setConfirmingDiscard(true);
  else onClose();
};
```

---

## 9. Disabled vs read-only

| Attribute | Focusable | Submitted with the form | Looks | Use for |
|---|---|---|---|---|
| `disabled` | No | No | Greyed | The control cannot be used now (a dependent select with no parent chosen) |
| `readOnly` | Yes | Yes | Normal, not editable | The value is shown and copyable (an order number) |
| `aria-disabled="true"` | Yes | Yes (you must check it) | Greyed, still focusable | A disabled control that should stay in the tab order and explain itself |

Rules:

- A **disabled** field is skipped by Tab and by `FormData`. If its value must still be submitted, use `readOnly`.
- A **disabled button** hides its reason from some screen readers. Explain the reason in text near the button, or use `aria-disabled` plus a message.
- **Read-only is not a permission.** A field that is `readOnly` in the UI can still be edited by a crafted request. The server must enforce it (see [04](04-ROLE-BASED-UI-AND-PERMISSIONS.md): UI gating is never authorization).

SATURN disables the product and variant selects until a parent is chosen (`NewOrderPage.tsx`: `disabled={productId === ""}`). That is a dependent-field disable, the correct use of `disabled`.

---

## 10. Reset and `key`

Reset means "go back to the starting values". Three ways:

| Method | How | When |
|---|---|---|
| Set state | `setValues(INITIAL)` | Small forms in a page that stays mounted |
| `key` | `<Form key={record.id} />` | The form must start fresh for each record or each opening (react.dev "Preserving and Resetting State", cited in [02](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md)) |
| Unmount | `{open ? <Form /> : null}` | The form is only needed while open; state is discarded on close |

The `key` method is the most reliable: a new key means a new component instance, so all state (including `touched`, `serverError`, and any effect-based state) starts from the props. No reset effect is needed, and there is no frame showing old values.

```tsx
// Shape: the editor resets when the record changes.
function EditMember({ member }: { member: TeamMember | null }) {
  if (member === null) return null;
  return <EditMemberForm key={member.id} member={member} />;
}
```

SATURN uses this in `EditMemberModal.tsx` (§15.3).

A reset that must keep some values (a "keep my address" checkbox) is not a full reset. Write it as an explicit function, not as `key`.

---

## 11. Submission: pending, retry, idempotency

### 11.1 The states

A submit button has at least four states: idle, pending (request in flight), success (navigate or close), error (show a message, allow retry). Disable the button while pending so the user cannot send twice. Show a spinner or "saving" text in the button.

Pending must be real. A `setSaving(true)` before `await` and `setSaving(false)` in `finally` is the minimum. A pending flag that is set but never cleared on error is a common bug.

### 11.2 Idempotency keys

A request that creates a record can be retried by the user, or sent twice by a flaky network. An idempotency key (a UUID sent as a header) lets the server return the first result instead of creating a second record.

The rule for the key: **the same logical submission keeps the same key; a changed payload gets a new key.** Generating a new key on every click defeats the purpose. SATURN's `NewOrderPage.tsx` stores `keyRef = { body, key }` and reuses the key while the JSON body is unchanged (§15.2).

### 11.3 Retry

After a failure, the user may retry. The retry must send the same values (not reset them). React Query's `mutation.mutate` again does that. A "cancel" during a long request needs an `AbortController` and a decision about whether the server already did the work.

---

## 12. Form libraries

### 12.1 What they add

| Need | Native React (useState) | React Hook Form (RHF) | Formik |
|---|---|---|---|
| Field registration | Write `value` and `onChange` per field | `register("email")` returns props | `<Field>` or `useField` |
| Re-render per keystroke | Yes, for the form component | Avoided for uncontrolled inputs (values in refs) | Yes, whole form re-renders |
| Validation | Your functions | Built-in rules or a resolver (Zod, Yup) | Built-in or Yup |
| Touched and dirty | Your state | Provided (`formState.touchedFields`, `dirtyFields`) | Provided |
| Arrays (dynamic rows) | Your code | `useFieldArray` | `FieldArray` |
| Bundle size | None | A small library | Larger |
| Maintenance status | n/a | Active (verify before adopting) | Less active in recent years (verify) |

The maintenance notes in the last row are not verified in this session and must be checked before any decision. The table is a guide, not a benchmark.

### 12.2 Where SATURN stands

SATURN uses **native React state** (`useState`, `useMemo`, a pure validator) and no form library. The RESEARCH_PLAN lists React Hook Form under "Not used". The project guide does not list it either. The SATURN forms are small enough (a few fields, one validator per form) that native state is clear. The cost grows with the number of dynamic rows and cross-field rules (the order lines are the largest case; §15.2).

### 12.3 When a library is worth it

- Many fields with per-field async validation.
- Large dynamic arrays with validation per row.
- A schema shared between client and server (Zod, see [09](09-DYNAMIC-AND-SERVER-DRIVEN-UI.md)), with the form generated from it.

For SATURN, a schema shared with the API (`packages/contracts` uses Zod per the project guide) is the strongest reason to add a resolver later. That is an open question (§18 below), not a recommendation to add a library now (RESEARCH_PLAN owner decision 2: no new libraries unless a doc justifies one).

---

## 13. React 19 `useActionState` and `useFormStatus` (19 only)

This section is labelled **React 19 only**. SATURN's installed React is 18.3.1 (`apps/web/node_modules/react`, checked for this document), so none of this applies to SATURN today.

### 13.1 `useActionState`

From the react.dev reference (fetched for this document, §17):

- Signature: `const [state, dispatchAction, isPending] = useActionState(reducerAction, initialState, permalink?)`.
- `reducerAction` receives the previous state first, then the payload. For a `<form action>`, the payload is `FormData`, so the action is `(prevState, formData) => newState`.
- `isPending` is true while dispatched actions run. Calls are queued and run in order, so each receives the previous result.
- When `dispatchAction` is used as a form `action`, the update is wrapped in a Transition automatically. Outside a form, call it inside `startTransition`, or React logs a warning.
- The page's sample project pins React to `19.0.0`. The reference text does not put a version label on the hook itself, so the "19 only" label comes from the sample and from the React 19 release (cited from [01](01-UI-ARCHITECTURE-FUNDAMENTALS.md); the React 19 release post was in the SOURCE_REGISTER).

A form with `useActionState` (shape only, **not type-checked**: the installed `@types/react` is 18.3):

```tsx
// React 19 only. Not type-checked in this session (installed react is 18.3.1).
import { useActionState } from "react";

async function saveProfile(prevState: { error: string | null }, formData: FormData) {
  const email = String(formData.get("email") ?? "");
  if (!email.includes("@")) return { error: "invalid" };
  // ... await the server call; return { error: null } on success
  return { error: null };
}

export function ProfileForm() {
  const [state, formAction, isPending] = useActionState(saveProfile, { error: null });
  return (
    <form action={formAction}>
      <input name="email" />
      {state.error ? <p role="alert">{state.error}</p> : null}
      <button disabled={isPending}>Save</button>
    </form>
  );
}
```

### 13.2 `useFormStatus`

`useFormStatus` is exported from `react-dom` in React 19. It gives `pending` for the nearest parent `<form>`, and it must be called in a **child** component of the form, not in the component that renders the form. The fetched react.dev page for `useActionState` does not cover `useFormStatus`, so this rule is **unverified** in this document (from knowledge; check the react-dom reference before relying on it).

### 13.3 What changes against SATURN's pattern

- Native form actions remove the `touched`/`serverError` boilerplate for simple forms, but they do not give field-level live validation. Live validation still needs `useState` or a library.
- They fit server-driven forms (permalink with server components). SATURN is a client-rendered console on Vite, so the server-component benefit does not apply.
- A React 19 migration is a Phase B question and not part of this research. The migration note in [01](01-UI-ARCHITECTURE-FUNDAMENTALS.md) (React 19 changes) applies.

---

## 14. Comparison tables

### 14.1 Form approaches

| Approach | Values | Errors | Touched and dirty | Async | Best for | React version |
|---|---|---|---|---|---|---|
| Controlled `useState` + pure validator (SATURN) | State | Derived | State | Manual | Small to medium forms, full control | 18 and 19 |
| Uncontrolled inputs + `FormData` | DOM | Manual | Manual | Manual | Simple submit-only forms | 18 and 19 |
| React Hook Form | Refs (mostly) | Resolver | Provided | Provided | Many fields, arrays | 18 and 19 (check the library version) |
| Formik | State | Yup or custom | Provided | Manual | Existing Formik code | 18 and 19 (check the version) |
| React 19 `useActionState` | Form data | Returned state | Manual | Actions | Form-action flows, server rendering | 19 only |

### 14.2 Interaction states

| State | Visible to user | Keyboard | Screen reader | Example |
|---|---|---|---|---|
| Idle | Normal | Focusable | Label | A form before any input |
| Touched | Error appears after blur | Same | `aria-invalid` on error | Email left blank |
| Invalid | Message text | Same | Announced via `aria-describedby` or alert | "Enter a valid email" |
| Pending | Spinner, disabled button | Button not focusable (disabled) or `aria-disabled` | "Saving" announced via `aria-busy` or status | Save in flight |
| Success | Toast or navigation | Focus moves to the result | Status | Order created |
| Error (server) | Message at form level | Focus to the message or first field | `role="alert"` | Duplicate email |
| Dirty | Save enabled, warning on leave | Same | Not required | Edited profile |
| Read-only | Value shown, not editable | Focusable | "Read only" from the input | Order number |
| Disabled | Greyed | Not focusable | Not announced as a control | Variant select with no product |

---

## 15. In SATURN

All paths are under `saturn/apps/web/src/`.

### 15.1 `pages/orders/order-draft.ts`: the draft model

`order-draft.ts` (165 lines) holds the order form as plain data and pure functions. It is not a React file.

- **Types:** `OrderDraft` (strings for every field, `paymentMethod` as a union, `lines: DraftLine[]`), `DraftLine` (quantity and `unitPrice` kept as typed strings, with the currency), `DraftErrors` and `LineErrors` (error codes, not messages).
- **`emptyDraft()`** returns the starting values. Used by `NewOrderPage` as the `useState` initial value.
- **`parseQuantity(input)`** accepts only whole positive numbers after trimming. Returns `null` otherwise. Pure.
- **`validateOrderDraft(draft)`** returns the error codes: `phone` and `line1` and `governorate` are "required" when empty; `lines` is `"empty"` with no lines, otherwise an array per line with `quantity: "invalid"` and `unitPrice: "required" | "invalid"`. The file comment says: "Field-level checks shown in the form. The API stays authoritative." That is the right split (§4.4).
- **`lineErrorsOf(errors)`** normalises the `lines` union (an array or `"empty"`) to an array for rendering.
- **`subtotalMinor(draft)`** sums only valid lines. Invalid lines count as zero, so the total never shows `NaN`.
- **`addLine(draft, variant)`** appends a line with quantity `"1"` and the variant's price formatted as major units (or empty if no price).
- **`buildCreateOrderPayload(draft)`** converts to the API shape: trims, drops empty optional fields (`line2`, `city`, `externalOrderId`), defaults `channel` to `"manual"`, parses quantity and price with the same helpers. It is documented as "Call only after `validateOrderDraft` reports no errors", which is a precondition, not a type-level guarantee (the `?? 0` fallbacks would silently send zero if the precondition were broken).

What is good:

- The draft is data, so it is testable (`order-draft.test.ts` exists next to it; its contents were not read for this document).
- Money stays as strings until the payload, so there is no float drift while typing.
- Error codes instead of messages.

What to watch:

- **Two conversions of the same string.** `parsePrice` is used both for validation and for the payload, and the `?? 0` fallback is a second guard. Keep them in one function so they cannot disagree.
- **The precondition is a comment.** A type that only has the valid shape (a parsed draft) would make the rule compile-time. Optional for now.

### 15.2 `pages/orders/NewOrderPage.tsx`: the order form

Observed in the file (550 lines; the parts read are listed here):

- **State:** `draft` (`useState(emptyDraft)`), `touched` (boolean for the whole form, not per field), `serverError` (string or null), `keyRef` (idempotency key, §11.2).
- **Derived:** `errors = useMemo(() => validateOrderDraft(draft), [draft])`, and `hasErrors` computed from `errors` with `useMemo`. Derived, not stored. Good.
- **Update:** `update(patch)` clears `serverError` and merges the patch. Every field goes through it. Clearing the server error on any edit is the rule in §4.4.
- **Submit:** `submit()` sets `touched`, clears `serverError`, and calls `mutation.mutate(buildCreateOrderPayload(draft))` only when there are no errors and at least one line. A blocked submit shows errors because `touched` is now true.
- **Mutation:** `useMutation` with `mutationFn` that computes the idempotency key. The key is reused while `JSON.stringify(payload)` is unchanged, and a new UUID is made when the body changes. On success it invalidates `["orders"]`, shows a toast (`duplicateNotice` when the server reports a duplicate), and navigates to the order. On error it sets `serverError` and shows an error toast.
- **Sub-sections** (`LinesSection`, `AddressSection`, and others) receive `draft`, `update`, `touched` and `errors` as props. They are presentational; the form owns the state.
- **Product and variant selects** are dependent: `LinesSection` has `productId` and `variantId` as local state, and the variant select is `disabled` until a product is chosen (`disabled={productId === ""}`). The `setVariantId("")` on product change is the handler-level reset from §5.

Issues to note (not bugs yet):

- **The key is reused on failure.** A failed request with the same body keeps the key, which is correct for a retry. A user who changes nothing and presses submit after a success would get the same key; the page navigates away on success, so this is rare.
- **`keyRef` is not reset after success.** Navigation unmounts the page, so no harm now.
- **`touched` is one flag for the whole form.** Once submit is pressed, every error shows, including those in sections the user has not visited. That is the "show all on submit" rule (§3), and it is consistent.
- **No unsaved-changes warning.** A grep of `apps/web/src` for `useBlocker`, `beforeunload` and the unstable prompt hook found no match (§15.6). Leaving the page with a draft loses it.

### 15.3 `pages/users/UsersPage.tsx`: `AddMemberModal`

`AddMemberModal` is defined in `UsersPage.tsx` (around line 387). The form is in the modal's body.

- **Mount:** the page renders `{adding ? <AddMemberModal open onClose={() => setAdding(false)} roles={...} /> : null}`, with a comment: "Mounted only while open, so a cancelled draft (email, password) never comes back." Closing unmounts the form, so the password does not survive a cancel. This is the v1.7 change in the changelog.
- **State:** one object `values` (`email`, `fullName`, `role`, `password`) plus `touched` and `serverError`. The validator is `validateInvite(values)`, called on each render. Derived.
- **Role clamp effect:** a `useEffect` sets `role` to `"manager"` (or the first allowed role) when `values.role` is not in `roles`. This is effect-based state sync, which react.dev calls out as avoidable ([02 §3](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md), "You Might Not Need an Effect"). The same result can be derived: compute `effectiveRole = roles.includes(values.role) ? values.role : defaultRole` and send that. This is a proposal (§15.8).
- **Submit:** a `useMutation` with `inviteMember({...})`. On success it shows a toast, invalidates `["users"]`, resets `values`, `touched` and `serverError`, then calls `onClose`. On error it sets `serverError` from `problemDetail(error)` or a fallback.
- **Field errors:** `fieldError(code, message)` returns the message only when `touched && code`. Touched is set on submit (the submit button handler is in the modal footer, not read in full for this document).
- **Password** is held in React state while the dialog is open, and is discarded on unmount (cancel or success). It is not persisted. Good.

### 15.4 `pages/users/EditMemberModal.tsx`: the keyed edit form

`EditMemberModal.tsx` (99 lines) is the clearest example of the `key` pattern in SATURN.

- `EditMemberModal({ member, ...rest })` returns `null` when `member` is null, and otherwise renders `<EditMemberForm key={member.id} member={member} {...rest} />`. Its file comment explains: "every opening starts from that member's saved values (no reset effect, no frame showing the previous or empty values)." This is §10 exactly.
- `EditMemberForm` initialises `fullName` and `email` from `member` with `useState(member.fullName ?? "")` and `useState(member.email)`. Correct: they are initial values, read once per mount, and the key guarantees a fresh mount per member.
- `touched` is set on submit. `errors = validateDetails({ email })` is derived. The email error shows only when `touched && errors.email`, with "invalid" and "required" messages.
- `submit()` trims the name (empty becomes `null`), trims the email, awaits `onSave`, and calls `onClose` on success. On error, it sets `serverError` from `problemMessage(error, t("users.saveFailed"))` and shows it in a `role="alert"` paragraph.
- The `Modal` footer has a Save button with `onClick={() => void submit()}`. The `<form>` inside has `onSubmit={(event) => event.preventDefault()}` and **no submit button**. So pressing Enter in a field does not submit the form. This follows from the HTML rules for implicit submission (a form with no submit button and more than one text field does not submit on Enter). Not run in a browser; the behaviour is reasoned from the code and the HTML spec, and is marked unverified.
- `validateDetails` (imported from `./member-form`) was not read for this document.

### 15.5 Dialog forms and the v1.7 change

The v1.7 changelog lists these forms as mounted only while open: add member, edit member, add account, new product, edit product and create store. Two of them (add member and edit member) were read for this document. The rule for both is the same: a new mount per opening, so draft state (including a password) is discarded on close (§10). Closing a dialog with unsaved input discards it with no prompt (§8.3). That is consistent with "forms open fresh", and it is the reason the warning question in §15.6 matters for these dialogs.

### 15.6 Does any SATURN form warn on unsaved changes?

**No.** A search of `apps/web/src` for `useBlocker`, `beforeunload`, `unstable_usePrompt` and `useUnsavedChanges` returned no file. The forms that hold typed input and have no warning:

| Form | Where | What is lost when the user leaves |
|---|---|---|
| New order | `pages/orders/NewOrderPage.tsx` (route page) | The whole draft on in-app navigation, reload or tab close |
| Add member | `pages/users/UsersPage.tsx` (`AddMemberModal`, dialog) | Email, name, role, and password on Esc, scrim click or cancel |
| Edit member | `pages/users/EditMemberModal.tsx` (dialog) | Name and email edits on close |

The dialogs close on Esc, scrim click and Cancel without a prompt. The order page has no in-app guard. This is the largest data-loss risk in the forms: a long order draft lost by a misclick on a sidebar link.

The v1.7 "forms open fresh" change makes the dialog case intentional (a cancelled password should not come back), but it does not ask the user first. The open questions in §18 cover both.

### 15.7 Disabled and read-only in SATURN

- `disabled` is used for dependent selects (variant until a product is chosen) and for the submit button while a request is pending (`loading` on `Button`, which also disables it).
- `readOnly` was not found in the forms read for this document.
- The `Button` `loading` prop is used as the pending indicator on Save.

### 15.8 Proposals (not applied; for Phase B, owner approval needed)

| Item | Current | Proposal |
|---|---|---|
| Unsaved changes on `NewOrderPage` | No guard | `useBlocker` (data router) plus `beforeunload` while dirty; the blocker's confirm uses a localized dialog |
| Unsaved changes in dialog forms | Esc and Cancel close silently | `requestClose` checks dirty and asks once |
| `AddMemberModal` role clamp | `useEffect` sets role | Derive the effective role (§15.3) |
| Enter in `EditMemberModal` | Does not submit | Make the form's `onSubmit` call `submit`, and keep the footer button as `type="submit"` with `form=` |
| Server errors on field level | Form-level `serverError` only | Map known codes (duplicate email) to the field |
| Order draft contract | Comment says "call only after validation" | Make the valid shape a type (optional) |

---

## 16. Pitfalls checklist

- [ ] Values are stored as strings until a payload is built.
- [ ] Errors are derived from values, not stored.
- [ ] Errors show after touched or submitted, not on first render.
- [ ] Controlled inputs always have a string `value`.
- [ ] Dependent fields reset in the change handler, not in an effect.
- [ ] Dynamic rows have stable ids, not array indexes.
- [ ] Async checks are debounced and cancelled or ignored when stale.
- [ ] A form that resets for a new record uses `key`, not a reset effect.
- [ ] Submit is disabled while pending, and pending is cleared in `finally` or `onError`.
- [ ] The idempotency key changes only when the payload changes.
- [ ] A dirty form warns before leaving (`beforeunload` and router blocker) and before a dialog closes.
- [ ] `disabled` is not used where the value must still submit (use `readOnly`).
- [ ] UI `readOnly` and `disabled` are never the only permission check.
- [ ] Enter-to-submit works in dialog forms (a submit button or `onSubmit`).
- [ ] Field errors are linked to inputs (`aria-invalid`, `aria-describedby`) and the first invalid field gets focus on submit.
- [ ] React 19 form actions are not used in a React 18 codebase.

---

## 17. Sources and verification

### 17.1 Fetched for this document (official pages, 3 in total across docs 06 and 07)

| Source | URL | Used for | Status |
|---|---|---|---|
| react.dev, `useActionState` | https://react.dev/reference/react/useActionState | Signature, `prevState` first, `isPending`, Transition behaviour, sample pinned to 19.0.0 | Fetched; summarised by a model |

The other two fetches for this research pass were the APG dialog pattern and MDN `<dialog>`, both used in [06](06-MODALS-DRAWERS-AND-OVERLAY-MANAGEMENT.md). Total fetches: 3, as the brief allowed.

### 17.2 Cited from earlier docs or from knowledge (unverified in this document)

- `useFormStatus` rules (§13.2): exported from `react-dom`, must be used in a child of the form. Not on the fetched page.
- React Hook Form and Formik features and maintenance status (§12.1, §14.1). Not verified. Check the libraries' own docs before any decision.
- React Router `useBlocker` signature and blocker states (§8.2), from the React Router docs and the installed package version 7.18.5 (`react-router-dom`). The signature was type-checked; the behaviour was not run.
- `beforeunload` custom-text behaviour (§8.1): modern browsers ignore custom text. From knowledge; not checked on MDN in this session.
- Enter-to-submit rule for forms with no submit button (§15.4). From the HTML spec's implicit submission rules, from knowledge. Not run in a browser.
- The debounce delay of 300 to 500 ms (§7) is a common choice, not a standard.
- `aria-busy` and `aria-disabled` behaviour (§14.2): from knowledge, not re-checked.

### 17.3 Type-checked code

Compiled with `tsc` (TypeScript 5.9.3, `@types/react` 18.3.31, `react-router-dom` 7.18.5 from `apps/web/node_modules`), with SATURN's strict options from `saturn/tsconfig.base.json`. Files compiled from a scratch folder, not from `apps/web/src`:

- `src/07/b-unsaved-guard.ts`
- `src/07/a-controlled-form.tsx`
- `src/07/c-router-blocker.tsx`
- `src/07/d-multistep.ts`

Result: zero errors, together with the three doc 06 files (see `/private/tmp/claude-502/s/616130458840/scratchpad/doc06-07/`). Type-checking proves the types, not the behaviour.

Not type-checked (shape only, labelled in the text):

- The `AbortController` effect (§7).
- The `requestClose` snippet (§8.3).
- The React 19 `useActionState` form (§13.1). The installed types are React 18.3, so a React 19 type-check was not possible here.

### 17.4 Not verified

- No form was run in a browser. Behaviour claims about SATURN forms are read from code.
- `order-draft.test.ts`, `member-form.ts` (`validateDetails`, `validateInvite`) and the `Input` component's `aria-describedby` wiring were not read in full.
- No search was made for `readOnly` outside the forms read here.

---

## 18. Open questions for the owner

1. Should the order draft survive a reload or an accidental navigation (session storage, or a warning only)? The answer decides between a warning and storage.
2. Should dialog forms ask before discarding typed input on Esc or cancel? v1.7 made them open fresh, which is compatible with a prompt.
3. Is a Zod schema shared with `packages/contracts` worth a form resolver later, or is the manual validator enough for the current forms?
4. Is React 19 planned? If yes, the form actions in §13 become an option for simple forms. If not, §13 stays reference material.
5. Should Enter submit `EditMemberModal`? It is the behaviour users expect in a form dialog.
