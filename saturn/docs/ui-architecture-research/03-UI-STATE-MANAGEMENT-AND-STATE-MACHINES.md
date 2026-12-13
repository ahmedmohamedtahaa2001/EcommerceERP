# 03 — UI State Management and State Machines

> **Batch 2 · Domain B (UI states, state machines), plus the state side of H.**
> Answers the *WHEN* of the central question. At this moment, is the thing on screen
> loading, empty, failed, stale, saving, offline or forbidden? Which code owns that answer,
> and how do we stop the UI from reaching a combination that should be impossible?

**Related docs**

| Doc | Why you would jump there |
|---|---|
| [01 UI Architecture Fundamentals](01-UI-ARCHITECTURE-FUNDAMENTALS.md) | The S/D/P/R/V/I/C decision model (§1). This doc is the depth on **S** (State) and the interaction part of **I**. It also covers where **D** (server state) is cached. |
| [02 Conditional Rendering & Visibility](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md) | How a state *becomes* UI: lookup maps (§4.4), early return (§4.5), keys and state reset (§3). Doc 02 §8.4 covers always-mounted live regions, and this doc reuses that rule. |
| [04 Role-Based UI & Permissions](04-ROLE-BASED-UI-AND-PERMISSIONS.md) | Where *unauthorized* (401) and *forbidden* (403) come from and how the server enforces them. Here they are only UI states. |
| [05 Routing & Navigation](05-ROUTING-AND-NAVIGATION-ARCHITECTURE.md) | URL state in depth (search params, deep links), route guards, loaders. |
| [07 Forms & Interaction States](07-FORMS-AND-INTERACTION-STATES.md) | Field-level state (dirty, touched, validation), form libraries, React 19 actions. §7 here is the *flow* of a multi-step form, not its fields. |
| [09 Dynamic & Server-Driven UI](09-DYNAMIC-AND-SERVER-DRIVEN-UI.md) | Feature flags and remote config (the **C** input), which are another kind of server state. |
| [10 Accessibility & Rendering Performance](10-ACCESSIBILITY-AND-RENDERING-PERFORMANCE.md) | Live regions, focus and re-render cost in depth (Context updates, selectors). |
| [11 Production UI Architecture](11-PRODUCTION-UI-ARCHITECTURE.md) | The UI-state layer of SATURN, built on §10 here. |
| [README](README.md) | Index and cheat-sheet. |

**Versions.** SATURN runs React 18.3 and `@tanstack/react-query` `^5.62.0`. The lockfile resolves this to **5.107.1**.
Every example is React 18-compatible TypeScript. The few React 19 notes are labelled.
Libraries SATURN does **not** use (Zustand, Redux Toolkit, XState) appear as research only (RESEARCH_PLAN §1).
For those, the versions type-checked here are `zustand` 5.1.0, `@reduxjs/toolkit` 2.16.0, `xstate` 5.33.5 and `@xstate/react` 6.1.0.

**Glossary (RESEARCH_PLAN §4, used exactly).**
**Server state** is a cached copy of data the server owns (TanStack Query).
**Client/UI state** is state the browser owns (open/closed, selection, draft).
**URL state** is state kept in the path or search params.
**401 Unauthorized** means not authenticated. **403 Forbidden** means authenticated but not allowed.
**Mounted / hidden / unmounted** have the RESEARCH_PLAN §4 meanings (doc 02 §2 applies them).

---

## Contents

1. [Mental model](#1-mental-model)
2. [The UI state catalogue](#2-the-ui-state-catalogue)
3. [TanStack Query v5 states and how they map to UI states](#3-tanstack-query-v5-states-and-how-they-map-to-ui-states)
4. [Why independent booleans create impossible states](#4-why-independent-booleans-create-impossible-states)
5. [Tools: useState, useReducer, Context, Zustand, Redux Toolkit, XState](#5-tools)
6. [Concepts: machines, statecharts, derived state, transitions, sync, persistence](#6-concepts)
7. [Worked example: a multi-step form, twice](#7-worked-example-a-multi-step-form-twice)
8. [Decision table: which state goes where](#8-decision-table-which-state-goes-where)
9. [Comparison tables](#9-comparison-tables)
10. [In SATURN](#10-in-saturn)
11. [Pitfalls checklist](#11-pitfalls-checklist)
12. [Sources](#12-sources)

---

## 1. Mental model

### 1.1 Three owners, one screen

Every value a screen reads has exactly one **owner**. Most state bugs come from a value with two
owners: copied from the server into `useState`, or mirrored from the URL into a store.

| Kind (glossary) | Owner | Lives | Survives reload? | Shared across tabs? | Example in SATURN |
|---|---|---|---|---|---|
| **Server state** | The API; the browser holds a *cache* | TanStack Query cache | No (refetched) | No (each tab has its own cache) | `["orders", "window", …]`, `["session"]` |
| **URL state** | The address bar | `location.pathname`, `?search` | Yes | Copy/paste a link | `/orders?stage=action&q=…` |
| **UI state** (local) | One component | `useState` / `useReducer` | No | No | `cancelOpen`, the new-order `draft` |
| **UI state** (shared) | A subtree or the app | Context, store, or machine | Only if persisted | Only if synced | locale (`I18nContext`), sidebar sections |
| **Persisted UI state** | The browser | `localStorage` / `sessionStorage` | Yes | `localStorage`: yes, via the `storage` event | `saturn.session`, `saturn.locale` |

On top of these sits the **lifecycle**: idle, loading, error, submitting and the rest. A lifecycle is
not a fourth kind of data. It is the *status of a process*: a fetch, a mutation, a wizard. Every
process should have **one** status value, not a handful of booleans (§4).

### 1.2 Diagram

```mermaid
flowchart TB
  subgraph Server["Server (source of truth)"]
    API[(SATURN API + DB)]
  end
  subgraph Browser
    URL["URL state<br/>path + search params"]
    QC["Server-state cache<br/>TanStack Query<br/>status + fetchStatus"]
    LOCAL["Local UI state<br/>useState / useReducer<br/>(or a machine)"]
    SHARED["Shared UI state<br/>Context / store"]
    STORE["Persisted UI state<br/>localStorage / sessionStorage"]
  end
  API -- "fetch / refetch / live events" --> QC
  LOCAL -- "mutations" --> API
  URL -- "query keys, filters" --> QC
  STORE -- "initial value" --> SHARED
  SHARED -- "write-through" --> STORE
  QC --> VIEW["View = f(state)<br/>one UI state at a time"]
  URL --> VIEW
  LOCAL --> VIEW
  SHARED --> VIEW
```

### 1.3 Three rules that follow

1. **Store the minimum; derive the rest.** If a value can be computed from props, other state, the URL or
   the query cache, compute it during render (react.dev, *Choosing the State Structure*: "Avoid redundant state").
2. **One process, one status.** A fetch, a submit or a wizard has one discriminated `status`. Flags such as
   `isLoading` are *derived from* it, never stored next to it.
3. **Transitions, not setters.** Name what *happened* (`"submitCancelled"`) and let one function decide
   the next state. A reducer or a machine then guards against events that make no sense in the
   current state, such as a late response.

---

## 2. The UI state catalogue

### 2.1 The full list

"Detect" says how code knows it is in the state. "Shows" says what the UI should do. "A11y" says what to announce.
The rule from doc 02 §8.4 applies to every announcement: the live region must **already be mounted**
before its text changes. `role="alert"` is the exception, because it is announced in most cases even
when it is injected (MDN, *ARIA live regions*).

| # | State | Definition | Detect (TanStack v5 / React) | UI shows | A11y |
|---|---|---|---|---|---|
| 1 | **Idle** | Nothing has been asked yet (query disabled, form untouched, mutation not fired) | Query: `status === "pending" && fetchStatus === "idle"`. Mutation: `status === "idle"` | The prompt to act ("Search for a customer") or nothing; **not** an empty state | Nothing to announce |
| 2 | **Initial loading** | First fetch in flight, no data to show | `isLoading` (= `isPending && isFetching`) | Skeleton shaped like the content | Container `aria-busy="true"`; polite "Loading X" in an always-mounted status region |
| 3 | **Loading** (generic) | Any wait the user must sit through before acting (route chunk, step change) | Route: lazy chunk pending; local `status: "loading"` | Skeleton or spinner in place; keep layout stable | Same as 2. Do not move focus |
| 4 | **Background fetching** | Data is shown and a refetch is running | `isFetching && !isPending` (= `isRefetching`) | Keep the data; at most a small spinner or progress bar | Usually silent. Announcing every refetch is noise |
| 5 | **Success** | The read or write finished and the result is shown | Query `status === "success"`; mutation `isSuccess` | The data, or a confirmation | Writes: polite confirmation (toast in a mounted region) |
| 6 | **Empty** | Success, but there is nothing to show | Success **and** `isEmpty(data)` (a screen-specific rule) | Guidance: why it is empty and what to do; distinguish "no data yet" from "no match for these filters" | Polite status text |
| 7 | **Error** | The read or write failed and there is nothing good to show | Query: `isLoadingError` (`isError && data === undefined`). Mutation: `isError` | Message in the user's language, a reference id for 5xx, Retry when retrying can help | `role="alert"`; for a form, move focus to the error summary |
| 8 | **Partial success** | A batch where some items succeeded and some failed, or a page where some panels loaded and some did not | The batch's per-item results, or per-query state | Counts **and** the failed items, kept selected, with "Retry failed" | One polite summary ("12 done, 3 failed"), not one alert per item |
| 9 | **Disabled** | An action exists but cannot run now (preconditions missing) | Derived from state: `!canSubmit` | Control greyed out **with the reason nearby** | Native `disabled` removes it from the tab order. Prefer `aria-disabled="true"` plus a guard when people need to find it and read why |
| 10 | **Read-only** | Data visible, not editable by this person or in this phase | Permission (doc 04) or a lifecycle rule (order shipped) | Plain text or `readOnly` inputs; no edit affordances | `readOnly` inputs stay focusable and readable; `disabled` ones do not |
| 11 | **Pending** | A request was accepted by the client and is waiting for a result (queued, or a mutation in flight) | Mutation `isPending`; for queued writes, the queue's own status | Marker on the affected item ("saving…", "queued") | Polite status on change |
| 12 | **Submitting** | The user's own form submission is in flight | Mutation `isPending` or local `status: "submitting"` | Submit shows progress; inputs locked; offer **Cancel** if the work is long | `aria-busy` on the form. Keep focus on a still-focusable control (see 9) |
| 13 | **Optimistic** | The UI shows the expected result before the server confirms | Mutation `isPending` + `variables`, or a cache write in `onMutate` | The new value, visually marked as unconfirmed; roll back or mark failed on error | Announce the failure, not the optimistic success |
| 14 | **Offline** | The browser has no network | `navigator.onLine === false`, `online`/`offline` events, TanStack `onlineManager`; queries report `fetchStatus === "paused"` | A banner; queued or paused actions marked; no "empty" screens | Polite banner in an always-mounted region (doc 02 §8.4) |
| 15 | **Stale** | Shown data may be outdated: older than `staleTime`, invalidated, or a refetch failed | `isStale`; `isRefetchError` (refetch failed, data kept) | Keep the data. When it matters, show "updated 5 min ago" or "could not refresh, Retry" inline | Inline message; `role="alert"` only when the refresh failure matters to the task |
| 16 | **Suspended** | A component threw a promise to the nearest `<Suspense>` (lazy code, `useSuspenseQuery`) | The nearest `<Suspense fallback>` is showing | The fallback for that boundary | The fallback needs its own status text; a whole-page fallback should not steal focus |
| 17 | **Unauthorized (401)** | Not authenticated: no session, or it expired or was revoked | HTTP 401; session query returns `null` | Send to sign-in; **keep unsaved drafts** where possible; never show a generic "error" | Sign-in page heading gets focus after redirect |
| 18 | **Forbidden (403)** | Authenticated, but not allowed this resource or action | HTTP 403; or a client permission check fails (UI gating) | A clear "no access" view naming what is missing and who can grant it; **no Retry** (it cannot change) | A heading inside the view; polite status |

Two more states are useful in practice: **not found (404)** (a deleted order) and **conflict (409)**
(someone else changed the record). Both are errors that deserve their own view, because "Retry" does not fix them.

### 2.2 How the states group

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Idle
  Idle --> InitialLoading: enabled / first fetch
  InitialLoading --> Success: data
  InitialLoading --> Empty: data, nothing to show
  InitialLoading --> Error: failed after retries
  InitialLoading --> OfflinePaused: network lost
  OfflinePaused --> InitialLoading: back online
  Error --> InitialLoading: Retry
  Success --> BackgroundFetching: refetch / invalidate
  BackgroundFetching --> Success: new data
  BackgroundFetching --> StaleRefetchError: refetch failed (data kept)
  StaleRefetchError --> BackgroundFetching: Retry
  Error --> Unauthorized: 401
  Error --> Forbidden: 403
```

The diagram is for **one read**. Writes have their own small machine: idle → pending (submitting / optimistic) → success | error.
Session states (unauthorized) and connectivity (offline) are **app-wide** and live above every page.

### 2.3 Five confusions to avoid

- **Idle is not empty.** A search box with nothing typed is idle. "No customers match 'xyz'" is empty.
  A disabled query reports `isLoading === false` and `data === undefined`. A component that only checks
  `isLoading`, then `isError`, then `rows.length === 0` will show "nothing here" for an idle query (§10, F3).
- **Offline is not empty and not error.** With the default `networkMode: 'online'`, a query that wants to fetch
  while offline is **paused**. Its `status` stays where it was and `isLoading` is `false`, because `isFetching` is
  `false` (verified in query-core 5.107.1 `queryObserver.ts`; TanStack *Network Mode* guide).
- **Stale is not error.** A failed background refetch keeps the old `data`. Replacing good data with an
  error box throws away information the user was using (§3.3, §10 F2).
- **Disabled is not read-only.** Disabled says "not now". Read-only says "you can look but not change".
  Forms submit `readOnly` values but not `disabled` ones (HTML behaviour, not re-checked for this doc (unverified); doc 07 covers forms).
- **401 is not 403.** 401 means "sign in again". 403 means "you are signed in and this is not yours to do". Showing a
  sign-in page for a 403 loops the user. Showing a "Retry" for a 403 promises something that cannot happen.

---

## 3. TanStack Query v5 states and how they map to UI states

All definitions below were checked on tanstack.com (v5 docs, "latest") and, where the page was
not explicit, in the installed source `@tanstack/query-core` 5.107.1.

### 3.1 Two axes: `status` (do we have data?) and `fetchStatus` (is the queryFn running?)

TanStack's rule of thumb: "The `status` gives information about the `data`: Do we have any or not?"
and "The `fetchStatus` gives information about the `queryFn`: Is it running or not?" Because of
background refetches, "all combinations for `status` and `fetchStatus` [are] possible" (*Queries* guide).

| `status` ↓ / `fetchStatus` → | `fetching` | `paused` | `idle` |
|---|---|---|---|
| **`pending`** (no data, no error) | **Initial loading** (`isLoading`) | **Offline, waiting** (`isPaused`) | **Idle** (disabled, or not started) |
| **`error`** (last fetch failed after retries) | Refetching **with data kept** (without data, a new fetch resets `status` to `pending`, so this cell needs data) | Data kept, refetch waits for network (same reason) | **Error**: `isLoadingError` (no data) or `isRefetchError` (data kept) |
| **`success`** (data in cache) | **Background fetching** (`isRefetching`) | Data shown, refetch waits for network | **Success** (maybe **stale**: `isStale`) |

Two details from the source:

- When a fetch starts and there is no data, `status` is reset to `pending` and `error` to `null`
  (`fetchState()` in `query.ts`). So pressing Retry after a first-load error goes back to *initial loading*.
- When a fetch fails and there **is** data, `status` becomes `error` but `data` is kept, and the query is marked
  invalidated (`query.ts`, the `'error'` case: "flag existing data as invalidated if we get a background error").

### 3.2 The derived flags, exactly

| Flag | Definition (tanstack.com, `useQuery` reference) | UI state |
|---|---|---|
| `isPending` | "no cached data, no data from `placeholderData` and no error" | Not yet anything to show (idle, loading **or** paused) |
| `isLoading` | "the same as `isFetching && isPending`": the first fetch is in flight | Initial loading |
| `isFetching` | "`true` whenever the `queryFn` is executing", including the initial fetch and background refetches | Any request in flight |
| `isRefetching` | `isFetching && !isPending`: background refetch only | Background fetching |
| `isPaused` | `fetchStatus === "paused"` | Offline, waiting |
| `isError` | `status === "error"`, **with or without data** | Do not use alone to replace content |
| `isLoadingError` | "has an error and no data to display" | Error (blocking) |
| `isRefetchError` | "has an error and still has data to display" (for infinite queries: not after a failed page fetch) | Stale + inline error |
| `isPlaceholderData` | "the data shown is the placeholder data" | Previous key's data shown while the new key loads |
| `isStale` | "invalidated or … older than the given `staleTime`" | Stale |

v4 meanings that changed are listed in the §11 pitfalls (*Migrating to TanStack Query v5*).

**Infinite queries.** A failed `fetchNextPage` sets `status` to `error` while keeping the pages already loaded. In
query-core 5.107.1 `infiniteQueryObserver.ts`, `isFetchNextPageError = isError && fetchDirection === 'forward'`, and
`isRefetchError` is explicitly `false` in that case. So a list that checks only `isError` **replaces all loaded rows with an
error** when "load more" fails (§10, F2).

### 3.3 Render order: check for data first

The TanStack guide's simple order is `isPending` → `isError` → data. That suits a first load. A console that refetches
often (SATURN refetches on every live event) needs one more rule: **if there is data, show it**, and report a
failed refresh *next to* it. The pure function below turns a query result into exactly one UI state. Because it is
pure, it can be unit-tested without rendering.

```ts
import type { UseQueryResult } from "@tanstack/react-query";

/** Stand-in for SATURN's ApiError (lib/api/client.ts): an HTTP status, 0 = network. */
export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

/** Every UI state a read can be in. One value at a time, by construction. */
export type QueryView<T> =
  | { kind: "idle" } // disabled, nothing asked yet
  | { kind: "offline-waiting" } // wants to fetch, paused by the network
  | { kind: "initial-loading" }
  | { kind: "unauthorized" } // 401: session gone (normally redirected before this renders)
  | { kind: "forbidden" } // 403: signed in, not allowed
  | { kind: "not-found" } // 404
  | { kind: "error"; error: unknown } // first load failed, nothing to show
  | { kind: "empty"; refreshing: boolean; refreshError: unknown } // refreshError: failed refetch, else null
  | {
      kind: "data";
      data: T;
      refreshing: boolean; // background refetch in flight
      placeholder: boolean; // showing the previous key's data
      stale: boolean; // refetch failed: still showing the last good data
      refreshError: unknown; // the error of that failed refetch, else null
    };

function statusOf(error: unknown): number | null {
  return error instanceof HttpError ? error.status : null;
}

/**
 * Maps a TanStack Query v5 result to one UI state. Pure, so it is unit-testable.
 * `isEmpty` decides what "no rows" means for this screen.
 */
export function queryView<T>(
  q: UseQueryResult<T>,
  isEmpty: (data: T) => boolean,
): QueryView<T> {
  // 1. We have data (real or placeholder): keep showing it, whatever else happens.
  if (q.data !== undefined) {
    const refreshing = q.fetchStatus === "fetching";
    if (isEmpty(q.data)) return { kind: "empty", refreshing, refreshError: q.isRefetchError ? q.error : null };
    return {
      kind: "data",
      data: q.data,
      refreshing,
      placeholder: q.isPlaceholderData,
      stale: q.isRefetchError,
      refreshError: q.isRefetchError ? q.error : null,
    };
  }
  // 2. No data and an error: classify it.
  if (q.status === "error") {
    const status = statusOf(q.error);
    if (status === 401) return { kind: "unauthorized" };
    if (status === 403) return { kind: "forbidden" };
    if (status === 404) return { kind: "not-found" };
    return { kind: "error", error: q.error };
  }
  // 3. No data, no error: status is "pending". fetchStatus says why.
  if (q.fetchStatus === "fetching") return { kind: "initial-loading" };
  if (q.fetchStatus === "paused") return { kind: "offline-waiting" };
  return { kind: "idle" };
}
```

A renderer for it, with the always-mounted status region. The exhaustive `switch` turns a forgotten state into a
compile error:

```tsx
import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { queryView } from "./a-query-view";

interface QueryBoundaryProps<T> {
  query: UseQueryResult<T>;
  isEmpty: (data: T) => boolean;
  label: string; // accessible name of the region, e.g. "Orders"
  children: (data: T) => ReactNode;
  emptyView: ReactNode;
}

/**
 * One renderer for every state of a read. The live region is always mounted
 * (doc 02 §8.4); only its text changes.
 */
export function QueryBoundary<T>({ query, isEmpty, label, children, emptyView }: QueryBoundaryProps<T>) {
  const view = queryView(query, isEmpty);
  const busy =
    view.kind === "initial-loading" ||
    ((view.kind === "data" || view.kind === "empty") && view.refreshing);

  let announcement = "";
  let body: ReactNode;
  switch (view.kind) {
    case "idle":
      body = null;
      break;
    case "offline-waiting":
      announcement = "Offline. Waiting for the connection to load this list.";
      body = <p>Offline: this list loads when you are back online.</p>;
      break;
    case "initial-loading":
      announcement = `Loading ${label}`;
      body = <div aria-hidden="true" className="skeleton" />;
      break;
    case "unauthorized":
      body = <p>Your session ended. Sign in again.</p>;
      break;
    case "forbidden":
      body = <p>You do not have access to {label}. Ask an owner for the permission.</p>;
      break;
    case "not-found":
      body = <p>Not found.</p>;
      break;
    case "error":
      body = (
        <div role="alert">
          <p>{label} could not be loaded.</p>
          <button type="button" onClick={() => void query.refetch()}>Retry</button>
        </div>
      );
      break;
    case "empty":
      body = (
        <>
          {view.refreshError !== null ? (
            <p role="alert">
              Could not refresh; this may be out of date.{" "}
              <button type="button" onClick={() => void query.refetch()}>Retry</button>
            </p>
          ) : null}
          {emptyView}
        </>
      );
      break;
    case "data":
      body = (
        <>
          {view.stale ? (
            <p role="alert">
              Showing the last loaded data; refreshing failed.{" "}
              <button type="button" onClick={() => void query.refetch()}>Retry</button>
            </p>
          ) : null}
          <div style={view.placeholder ? { opacity: 0.6 } : undefined}>{children(view.data)}</div>
        </>
      );
      break;
    default: {
      const unreachable: never = view;
      body = unreachable;
    }
  }

  return (
    <section aria-label={label} aria-busy={busy || undefined}>
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {body}
    </section>
  );
}
```

**Effects and races.** Nothing here uses an effect. Out-of-order responses cannot reach the screen, because
TanStack caches each response under the key that requested it. A slow answer for `["orders","q=he"]` lands
in that key's entry, not in the one the screen now reads (`["orders","q=hello"]`). The race that react.dev
describes for hand-written `useEffect` fetching (*You Might Not Need an Effect*, "Fetching data") is handled by the cache key.

### 3.4 Keeping the previous data while a new key loads

When a filter or page changes, the query key changes and, by default, the new key starts in `pending`: the table
would flash a skeleton. `placeholderData: keepPreviousData` keeps the previous key's data on screen until the new data arrives,
and `isPlaceholderData` tells you that what is shown is not yet the answer for the current key. The TanStack example
disables "Next" while `isPlaceholderData` is true (*Paginated Queries* guide).

```tsx
import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

interface Page {
  items: readonly { id: string; name: string }[];
  hasMore: boolean;
}

async function fetchProducts(page: number, signal: AbortSignal): Promise<Page> {
  const res = await fetch(`/v1/products?page=${page}`, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as Page;
}

export function ProductPages() {
  const [page, setPage] = useState(0);
  const q = useQuery({
    queryKey: ["products", "page", page],
    // `signal` is aborted when this key goes out of date or unused,
    // so a superseded request is cancelled instead of finishing in the background.
    queryFn: ({ signal }) => fetchProducts(page, signal),
    placeholderData: keepPreviousData, // v5: replaces the removed `keepPreviousData: true` option
  });

  // One tree for every state, so the status region stays mounted (doc 02 §8.4).
  return (
    <div aria-busy={q.isFetching || undefined}>
      <p role="status" aria-live="polite" className="sr-only">
        {q.isPending ? "Loading products…" : ""}
      </p>
      {q.isLoadingError ? <p role="alert">Could not load products.</p> : null}
      {/* Dim while the previous page's data stands in for the new one. */}
      <ul style={q.isPlaceholderData ? { opacity: 0.6 } : undefined}>
        {q.data?.items.map((p) => <li key={p.id}>{p.name}</li>)}
      </ul>
      <button type="button" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
        Previous
      </button>
      <button
        type="button"
        // Same rule as the TanStack docs: no "next" until we know a next page exists.
        disabled={q.isPlaceholderData || !q.data?.hasMore}
        onClick={() => setPage((p) => p + 1)}
      >
        Next
      </button>
    </div>
  );
}
```

Notes:

- **Cancellation.** TanStack "provides each query function with an AbortSignal". When a query "becomes out-of-date or
  inactive, this signal will become aborted". If the `queryFn` does **not** use the signal, the request runs to completion and its result is still
  cached (*Query Cancellation* guide). Passing the signal to `fetch` saves bandwidth and server work when someone types fast.
- **Dim, do not hide.** Placeholder data is real data for the *previous* question. Mark it (opacity, a small
  "updating" label). Then nobody reads last week's totals as this week's.

### 3.5 Mutations: pending, submitting, optimistic

`useMutation` has its own status: `'idle' | 'pending' | 'success' | 'error'` (`MutationStatus` in query-core
`types.ts`). Two facts matter for UI state:

- "per-call callbacks fire only for the latest call you've made, and only while the component is still mounted"
  (*useMutation* reference). Put cache work (invalidate, rollback) in the `useMutation` options, not in `mutate(v, { onSuccess })`.
  Otherwise it is skipped when the user navigates away mid-request.
- "Mutations sharing the same `scope.id` run serially". This is a declarative way to stop two status changes on
  the same order from racing.

**Optimistic UI via `variables`** (no cache writes, no rollback). This is best when one place shows the result:

```tsx
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

interface Note {
  id: string;
  text: string;
}

declare function listNotes(orderId: string, signal: AbortSignal): Promise<Note[]>;
declare function addNote(orderId: string, text: string): Promise<Note>;

/** Optimistic UI without touching the cache: render `variables` while pending. */
export function OrderNotes({ orderId }: { orderId: string }) {
  const queryClient = useQueryClient();
  const notes = useQuery({
    queryKey: ["order-notes", orderId],
    queryFn: ({ signal }) => listNotes(orderId, signal),
  });
  const add = useMutation({
    mutationFn: (text: string) => addNote(orderId, text),
    // Returning the promise keeps the mutation "pending" until the list has refetched,
    // so the optimistic row and the real row never show together.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["order-notes", orderId] }),
  });

  return (
    <ul>
      {(notes.data ?? []).map((n) => <li key={n.id}>{n.text}</li>)}
      {add.isPending ? <li style={{ opacity: 0.5 }}>{add.variables}</li> : null}
      {add.isError ? (
        <li role="alert">
          {add.variables} (not saved){" "}
          <button type="button" onClick={() => add.mutate(add.variables)}>Retry</button>
        </li>
      ) : null}
    </ul>
  );
}
```

**Optimistic UI via the cache** with `onMutate` → `onError` rollback → `onSettled` invalidate. This is needed when several
components read the same data:

```ts
import { useMutation, useQueryClient } from "@tanstack/react-query";

interface Product {
  id: string;
  title: string;
}

declare function renameProduct(id: string, title: string): Promise<Product>;

/** Optimistic update through the cache, with rollback. Works across TanStack Query 5.x. */
export function useRenameProduct() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; title: string }) => renameProduct(v.id, v.title),
    onMutate: async (v) => {
      const key = ["product", v.id] as const;
      // 1. Stop in-flight refetches so they cannot overwrite the optimistic value.
      await queryClient.cancelQueries({ queryKey: key });
      // 2. Snapshot for rollback.
      const previous = queryClient.getQueryData<Product>(key);
      // 3. Write the optimistic value.
      queryClient.setQueryData<Product>(key, (old) => (old ? { ...old, title: v.title } : old));
      // 4. Whatever is returned here reaches onError/onSettled (3rd argument).
      return { previous };
    },
    onError: (_error, v, onMutateResult) => {
      if (onMutateResult?.previous !== undefined) {
        queryClient.setQueryData(["product", v.id], onMutateResult.previous);
      }
    },
    // Always re-sync with the server, success or failure.
    onSettled: (_data, _error, v) => queryClient.invalidateQueries({ queryKey: ["product", v.id] }),
  });
}
```

Version note: in 5.107.1, `onMutate(variables, context)` receives a second `context` argument (with `context.client`).
`onError`/`onSettled` receive the value returned by `onMutate` (named `onMutateResult` in the docs), then
`context`. The example above uses the `queryClient` from the closure and only the positional third argument,
so it compiles on every 5.x. (Which 5.x release added the `context` argument: unverified.)

### 3.6 Suspended: `useSuspenseQuery`

`useSuspenseQuery` suspends to the nearest `<Suspense>` instead of returning `isPending`. Its `data` is always defined,
and `status` is "either `success` or `error`". It does not accept `enabled`, `placeholderData` or `throwOnError`. A first-load
failure is thrown to the nearest error boundary. "If a background refetch fails, the cached data keeps rendering"
(*useSuspenseQuery* reference). It moves the loading and error branches out of the component into `<Suspense>` and an
error boundary, which is a structural choice (doc 05 covers route-level boundaries). SATURN does not use it today.
Its route `lazy` property already suspends per route chunk.

---

## 4. Why independent booleans create impossible states

### 4.1 Counting

`n` independent booleans allow **2ⁿ** combinations. Usually only about *n + 1* of them are meaningful.

| Flags | Combinations | Valid states | Invalid but representable |
|---|---|---|---|
| `isSending`, `isSent` (react.dev example) | 4 | 3 (`typing`, `sending`, `sent`) | 1 (both true) |
| `isLoading`, `isError`, `isEmpty`, `hasData` | 16 | 4 (loading, error, empty, data) | 12 |
| `validateOpen`, `returnOpen`, `cancelOpen`, `ticketOpen` (SATURN, `OrderDetailPage.tsx:48-51`) | 16 | 5 (none, or exactly one) | 11 |
| …plus `cancelNote` and `validationResult` that only mean something while their dialog is open | — | — | Every stale note or result from a previous opening |

react.dev puts it directly: two booleans "[leave] the door open for 'impossible' states … if you forget to call
`setIsSent` and `setIsSending` together, you may end up in a situation where both … are `true`". The fix is one
`status` with the valid values, and the booleans derived from it (*Choosing the State Structure*).

### 4.2 Discriminated union: make invalid states unrepresentable

```ts
// BEFORE: four independent flags → 2^4 = 16 combinations, only 4 make sense.
export interface FetchFlags<T> {
  isLoading: boolean;
  isError: boolean;
  isEmpty: boolean;
  data: T | null;
  error: unknown;
}
// Nothing stops { isLoading: true, isError: true, data: [...] }.

// AFTER: one discriminated union → exactly 4 shapes, and each carries only its own fields.
export type FetchState<T> =
  | { status: "loading" }
  | { status: "error"; error: unknown }
  | { status: "empty" }
  | { status: "success"; data: T };

export function describe<T>(s: FetchState<T>): string {
  switch (s.status) {
    case "loading":
      return "Loading…";
    case "error":
      return `Failed: ${String(s.error)}`;
    case "empty":
      return "Nothing here yet";
    case "success":
      return "Loaded"; // s.data is typed T here, and only here
    default: {
      // Exhaustiveness check: adding a 5th status makes this line a compile error.
      const unreachable: never = s;
      return unreachable;
    }
  }
}
```

What the union buys:

- **Data lives only where it is valid.** `data` exists only on `success`, `error` only on `error`. Nothing is left
  behind from an earlier state.
- **Exhaustiveness.** The `never` check makes the compiler list every `switch` that forgot a new state.
- **The render maps one-to-one onto a lookup or `switch`** (doc 02 §4.4). A lookup map is the rendering half of a state machine.

### 4.3 Reducer: make invalid *transitions* unrepresentable

A union stops impossible *states*. It does not stop impossible *transitions*, such as "validated" arriving after
the dialog was closed. A reducer centralises transitions. Each action is checked against the current state, and a
meaningless action returns the same state object, so React skips the render (`Object.is` bail-out, react.dev *useReducer*).
This is the dialog cluster from `OrderDetailPage` remodelled:

```ts
// OrderDetailPage today (pages/orders/OrderDetailPage.tsx:48-55):
//   validateOpen, returnOpen, cancelOpen, ticketOpen  → 16 combinations
//   + cancelNote (meaningful only while cancelOpen)
//   + validationResult (meaningful only while validateOpen)
// Valid states: none open, or exactly one open → 5.

export interface ValidationResult {
  status: "validated" | "on_hold";
  reasons: readonly string[];
}

export type OrderDialog =
  | { kind: "none" }
  | { kind: "validate"; result: ValidationResult | null }
  | { kind: "return" }
  | { kind: "cancel"; note: string }
  | { kind: "ticket" };

export type DialogAction =
  | { type: "open"; dialog: "validate" | "return" | "cancel" | "ticket" }
  | { type: "close" }
  | { type: "cancelNoteChanged"; note: string }
  | { type: "validated"; result: ValidationResult };

export function dialogReducer(state: OrderDialog, action: DialogAction): OrderDialog {
  switch (action.type) {
    case "open":
      switch (action.dialog) {
        case "validate":
          return { kind: "validate", result: null };
        case "cancel":
          return { kind: "cancel", note: "" }; // the note can never leak into the next opening
        case "return":
          return { kind: "return" };
        case "ticket":
          return { kind: "ticket" };
      }
      break;
    case "close":
      return { kind: "none" };
    case "cancelNoteChanged":
      // Ignore the event unless the cancel dialog is the one open.
      return state.kind === "cancel" ? { kind: "cancel", note: action.note } : state;
    case "validated":
      if (state.kind !== "validate") return state;
      // A validated order closes the dialog; "on hold" keeps it open to show why.
      return action.result.status === "validated" ? { kind: "none" } : { kind: "validate", result: action.result };
  }
  return state;
}
```

`useReducer(dialogReducer, { kind: "none" })` replaces six `useState` calls. The cancel note now starts empty on every opening
by construction: no reset code to forget.

---

## 5. Tools

Each card answers the ten questions from the directive (what, problem, internals, use, avoid, trade-offs, a11y,
perf, interactions, production example).

### 5.1 `useState`

| Question | Answer |
|---|---|
| What | A state variable owned by one component instance. |
| Problem solved | Remembering a value between renders and re-rendering when it changes. |
| Internals | React stores it by **position** in the component (doc 02 §3). "The `set` function only updates the state variable for the *next* render." The current render keeps a snapshot. Equal values (`Object.is`) skip the re-render. A function passed to `useState` is a lazy initializer; a function passed to `set` is an *updater* that receives the pending state. In StrictMode, React calls initializers and updaters twice in development (react.dev *useState*). |
| Use when | Independent, local values: an input's text, one dialog's open flag, a toggle. |
| Avoid when | Several values change together or constrain each other (use one object, a union or a reducer). Also avoid it for copies of server data (use the query cache) and copies of props ("Don't mirror props in state"). |
| Trade-offs | Simplest API. Transitions are spread over handlers, so invariants are by convention only. |
| A11y | None directly. Keep the state that drives `aria-expanded` / `aria-busy` and the visible UI in **one** variable so they cannot disagree. |
| Perf | Re-renders the owner and its children. Keep it as low in the tree as possible (colocation; doc 10). |
| Interactions | **Stale closures:** a handler or timeout that captured `count` keeps the old value. Use `setCount(c => c + 1)` when the next value depends on the previous one, especially in async callbacks and intervals. |
| Production example | SATURN `NewOrderPage.tsx:43` (`draft`), `SyncFab.tsx:59` (`open`). |

### 5.2 `useReducer`

| Question | Answer |
|---|---|
| What | State plus a pure `reducer(state, action) → nextState`; components `dispatch` actions. |
| Problem solved | Many related updates spread across handlers; transitions that must be checked against the current state. |
| Internals | The reducer "must be pure". In StrictMode it is called twice in development. `dispatch` "has a stable identity". It updates state only "for the *next* render". The third argument is a lazy initializer (react.dev *useReducer*). The reducer always receives the **latest** state, which is why async results should be checked there (§7). |
| Use when | A status union, multi-step flows, or a list with add/remove/toggle. Use it whenever you need "this event is only valid in these states". |
| Avoid when | One or two independent values (overhead), or when the logic needs timers, invoked services, or nesting that a statechart expresses better (§5.6). |
| Trade-offs | Testable without React; transitions in one place. More code than `useState`. Side effects (fetch, ids, `crypto.randomUUID()`) must stay **outside** the reducer and be passed in through actions. |
| A11y | One state value drives both the visual and the announced status (§7.2 `announce()`). |
| Perf | Returning the same object for ignored actions skips re-renders. `dispatch` is stable, so it can go down through Context without re-rendering consumers. |
| Interactions | Pairs with Context (§5.3) and with TanStack Query: the reducer holds UI state, the cache holds server state. |
| Production example | Not used in SATURN today (`grep useReducer` finds none). Candidates: `OrderDetailPage` dialogs (§4.3), `OrdersBulkBar` progress. |

### 5.3 Context (with or without a reducer)

| Question | Answer |
|---|---|
| What | A way to pass a value to a subtree without props. **It is a transport, not a state manager.** The state still lives in a `useState`/`useReducer` in the provider. |
| Problem solved | Prop drilling of values many components need: locale, session, theme, a page-level selection. |
| Internals | Every consumer re-renders when the provider's `value` changes identity. react.dev's pattern splits **state** and **dispatch** into two contexts, wrapped in custom hooks, "so any component … can read the tasks and dispatch actions without the repetitive 'prop drilling'" (*Scaling Up with Reducer and Context*). |
| Use when | Values that change rarely (locale, session, density) or that belong to one feature subtree. |
| Avoid when | Values that change often and are read by many components that each need a small part: every consumer re-renders. Use a selector-based store (§5.4/5.5) or split the context. Never use it to cache server data: TanStack already shares it. |
| Trade-offs | Built in; no dependency. No selectors, so performance depends on how you split it. |
| A11y | None directly. |
| Perf | Memoise the `value` (`useMemo`) and split by update frequency. SATURN does this for i18n (`providers.tsx:39`). |
| Interactions | The provider position defines scope; remounting the provider resets the state (doc 02 §3). |
| Production example | SATURN `I18nContext` (`providers.tsx:70`), the Toast provider. |

```tsx
import { createContext, useContext, useReducer, type Dispatch, type ReactNode } from "react";

type Selection = ReadonlySet<string>;
type SelectionAction =
  | { type: "toggle"; id: string }
  | { type: "setAll"; ids: readonly string[] }
  | { type: "clear" };

function selectionReducer(state: Selection, action: SelectionAction): Selection {
  switch (action.type) {
    case "toggle": {
      const next = new Set(state); // never mutate `state`: StrictMode calls reducers twice
      if (next.has(action.id)) next.delete(action.id);
      else next.add(action.id);
      return next;
    }
    case "setAll":
      return new Set(action.ids);
    case "clear":
      return state.size === 0 ? state : new Set(); // same reference → React skips the render
  }
}

// Two contexts (react.dev, "Scaling Up with Reducer and Context"): components that only
// dispatch never re-render when the selection changes, because `dispatch` is stable.
const SelectionContext = createContext<Selection | null>(null);
const SelectionDispatchContext = createContext<Dispatch<SelectionAction> | null>(null);

export function SelectionProvider({ children }: { children: ReactNode }) {
  const [selection, dispatch] = useReducer(selectionReducer, new Set<string>());
  return (
    <SelectionContext.Provider value={selection}>
      <SelectionDispatchContext.Provider value={dispatch}>{children}</SelectionDispatchContext.Provider>
    </SelectionContext.Provider>
  );
}

export function useSelection(): Selection {
  const value = useContext(SelectionContext);
  if (value === null) throw new Error("useSelection must be used inside <SelectionProvider>");
  return value;
}

export function useSelectionDispatch(): Dispatch<SelectionAction> {
  const value = useContext(SelectionDispatchContext);
  if (value === null) throw new Error("useSelectionDispatch must be used inside <SelectionProvider>");
  return value;
}
```

### 5.4 Zustand (research only; not in SATURN)

| Question | Answer |
|---|---|
| What | A small external store whose hook takes a **selector**: "Select your state and the consuming component will re-render when that state changes" (zustand docs, *Introduction*). |
| Problem solved | Shared client state without providers, with per-component subscriptions. |
| Internals | A store outside React. The hook subscribes and compares the selected value with `Object.is`. A selector that returns a new object each time needs `useShallow` ("The computed selector will cause a re-render if the output has changed according to Object.is"). Middleware adds `persist` (storage, `partialize`, rehydration). |
| Use when | App-wide UI state read by many distant components: density, sidebar, a command-palette registry, a multi-panel editor's selection. |
| Avoid when | Server data (use TanStack). State local to one component. State that should be in the URL (filters). |
| Trade-offs | Little boilerplate; selectors. The state is a module-level singleton, so tests and multiple instances need care. A dependency (needs owner approval, RESEARCH_PLAN decision 2). |
| A11y | None directly. |
| Perf | Fine-grained re-renders through selectors. |
| Interactions | With `persist` it hydrates from storage. The `persist` docs expose `hasHydrated` and `onRehydrateStorage` for gating UI until hydration is done. |
| Production example | Type-checked sketch below. |

```ts
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { useShallow } from "zustand/react/shallow";

type Density = "compact" | "comfortable";

interface UiPrefs {
  density: Density;
  sidebarCollapsed: boolean;
  setDensity: (d: Density) => void;
  toggleSidebar: () => void;
}

// TypeScript needs the curried form create<T>()(…) (zustand docs, Advanced TypeScript).
export const useUiPrefs = create<UiPrefs>()(
  persist(
    (set) => ({
      density: "comfortable",
      sidebarCollapsed: false,
      setDensity: (density) => set({ density }),
      toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
    }),
    {
      name: "saturn.ui-prefs", // storage key; must be unique
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ density: s.density, sidebarCollapsed: s.sidebarCollapsed }), // no functions
    },
  ),
);

// Components select the smallest slice they need. A selector that returns a new
// object each time needs useShallow, or the component re-renders on every store change.
export function useDensity(): Density {
  return useUiPrefs((s) => s.density);
}
export function useSidebar(): { collapsed: boolean; toggle: () => void } {
  return useUiPrefs(useShallow((s) => ({ collapsed: s.sidebarCollapsed, toggle: s.toggleSidebar })));
}
```

### 5.5 Redux Toolkit (research only; RTK Query only for contrast)

| Question | Answer |
|---|---|
| What | "The **Redux Toolkit** package is intended to be the standard way to write Redux logic." `configureStore` "wraps `createStore`" with good defaults; `createSlice` generates reducers and action creators (redux.js.org, *Getting Started with RTK*). |
| Problem solved | A single, inspectable, serialisable event log for complex client state; time-travel debugging; strict one-way data flow. |
| Internals | One store; reducers per slice (Immer lets them "mutate" a draft); `useSelector` subscriptions; middleware (thunk by default). |
| Use when | Large teams with heavy, cross-cutting client state and a need for DevTools traces. |
| Avoid when | The state is mostly server state, as in SATURN. **RTK Query** is "purpose-built to solve the use case of data fetching and caching", the same job as TanStack Query. Running both would mean two caches. Hand-written `createStore` is legacy; RTK is the current API. |
| Trade-offs | More ceremony than Zustand; excellent tooling; a large mental model. |
| A11y | None directly. |
| Perf | Selector-based; memoised selectors for derived data. |
| Interactions | Can coexist with TanStack Query, but owning the same data in both is a bug factory. |
| Production example | Type-checked sketch below. |

```ts
import { configureStore, createSlice, type PayloadAction } from "@reduxjs/toolkit";

type Density = "compact" | "comfortable";
interface UiState {
  density: Density;
  sidebarCollapsed: boolean;
}
const initialState: UiState = { density: "comfortable", sidebarCollapsed: false };

const uiSlice = createSlice({
  name: "ui",
  initialState,
  reducers: {
    // Immer lets reducers "mutate" a draft; the result is still a new immutable state.
    densitySet(state, action: PayloadAction<Density>) {
      state.density = action.payload;
    },
    sidebarToggled(state) {
      state.sidebarCollapsed = !state.sidebarCollapsed;
    },
  },
});

export const { densitySet, sidebarToggled } = uiSlice.actions;

export const store = configureStore({ reducer: { ui: uiSlice.reducer } });
export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;
// In components: useSelector((s: RootState) => s.ui.density), useDispatch<AppDispatch>().
```

### 5.6 XState v5 (research only)

| Question | Answer |
|---|---|
| What | Statecharts as code: finite states, nested and parallel states, guarded transitions, and invoked actors (promises, callbacks, child machines). |
| Problem solved | Processes whose rules matter more than their data: wizards, checkout, upload with retry and cancel, connection lifecycles. Here the questions are "which events are legal now?" and "what runs while we are in this state?". |
| Internals | `setup({ types, actions, guards, actors })` declares typed implementations; `.createMachine(config)` builds the logic. `createActor(logic).start()` runs it ("The `interpret()` function has been renamed to `createActor()`", *Migration* guide). In React, `useMachine(machine)` "Returns a tuple of `[snapshot, send, actorRef]`" and runs the actor for the component's lifetime. `useSelector` re-renders only on a selected change (stately.ai *@xstate/react*). An invoked actor "will start when the state is entered, and stop when the state is exited". If the state is exited first, "the result of the promise is discarded" (*Invoke*). `fromPromise` gets `{ input, signal }`. The signal is aborted when the actor is stopped: a **source finding, not in the docs** (xstate 5.33.5, `XSTATE_STOP` → `controller.abort()`); the docs only say the result is discarded. |
| Use when | A flow has more than about five states with rules between them, timeouts, retries, cancellation, or parallel regions, and designers or QA benefit from a diagram. |
| Avoid when | Simple loading/error/data of a read (TanStack already models it); trivial toggles. |
| Trade-offs | Explicit, visualisable, testable without React. A new vocabulary and a dependency (XState v5 "requires TypeScript version 5.0 or greater"). It can feel heavy for small flows. |
| A11y | `snapshot.can(event)` gives "is this action available?" for `aria-disabled`. Status text derives from `snapshot.matches(...)`. |
| Perf | One actor per mounted component; `useSelector` limits re-renders. |
| Interactions | Keep server data in TanStack; let the machine invoke mutations or call `queryClient` in actions. Do not copy query data into machine context unless the machine owns a draft of it. |
| Production example | §7.3. Not in SATURN. |

**v4 APIs not to use:** `interpret` (now `createActor`), `cond` (now `guard`), `services` (now `actors`), `schema`
(renamed `types`) and `tsTypes` (moved to `types.typegen`; typegen does not apply to `setup`, so use `setup({ types })`),
`predictableActionArguments` (no longer needed) (*Migration* guide).

---

## 6. Concepts

### 6.1 Finite state machines vs statecharts

A **finite state machine** has a finite set of states, one active at a time, and transitions `(state, event) → state`.
The reducers in §4.3 and §7.2 are hand-written FSMs: the `status` field is the state and actions are events.

A **statechart** adds three things that keep machines small as they grow:

| Feature | Meaning (stately.ai) | Why it matters in a UI |
|---|---|---|
| **Hierarchical (parent / compound) states** | "Child states are nested inside their parent states." A parent state must name an initial child. A transition on the parent applies whichever child is active | `review` with children `quoting`, `quoteFailed`, `ready`: **Back** is declared once on `review` (§7.3) |
| **Parallel states** | "a state that has multiple child states" all active at once. Its value is an object such as `{ track: 'paused', volume: 'normal' }` | Independent regions that would otherwise multiply: `{ connection: online/offline } × { editor: editing/saving }` |
| **Guarded transitions** | "Each transition will be tested in order, and the first transition whose `guard` evaluates to `true` will be taken." Guards "should be pure, synchronous functions" | "Next" only when the step is valid; a fallback transition without a guard at the end |

Parallel states are also the honest model for SATURN's shell. Connectivity, session and sync run at the same time and
independently. Modelling them as one flat status would multiply the states (2 × 3 × 3 = 18 flat states for
three small regions).

```mermaid
stateDiagram-v2
  state Shell {
    state Connectivity {
      [*] --> Online
      Online --> Offline: offline event
      Offline --> Online: online event
    }
    --
    state Session {
      [*] --> Checking
      Checking --> SignedIn: me() ok
      Checking --> SignedOut: 401
      Checking --> Unavailable: network or 5xx
      Unavailable --> Checking: Retry
      SignedIn --> SignedOut: any 401
    }
    --
    state Sync {
      [*] --> Quiet
      Quiet --> Running: run / live event
      Running --> Quiet: finished
      Running --> Partial: some steps failed
      Partial --> Running: Sync now
    }
  }
```

### 6.2 Derived state: "don't store what you can compute"

react.dev: "When something can be calculated from the existing props or state, don't put it in state. Instead, calculate it
during rendering" (*You Might Not Need an Effect*). Its reasons are faster (no cascading updates), simpler, and less error-prone.

| Derive (compute in render) | Store |
|---|---|
| `isSubmitting = status === "submitting"` | `status` |
| `errors = validate(draft)`, `hasErrors` | `draft`, `touched` |
| `rows = sort(filter(data, q), sort)` | `q`, `sort` (often in the URL) |
| `running = data.inProgress \|\| run.isPending` | Nothing: both come from TanStack |
| `canCancel = nextStatuses.includes("cancelled")` | Nothing: from server data |
| "Is the selected row still in the list?" `selected ∩ ids` | `selected` |

Use `useMemo` only when the computation is measurably expensive (doc 10). Copying server data into `useState`
"so it can be edited" makes two owners. Either edit a **draft** that starts from the data (keyed by the record id, doc 02 §3.2)
or edit through a mutation.

### 6.3 Transitions: events, not setters

A setter API (`setStatus("submitting")`) lets any code put the UI in any state. An event API (`dispatch({ type: "submitStarted" })`,
`send({ type: "SUBMIT" })`) lets the reducer or machine decide, and ignore what is not allowed. Benefits:

- **Late responses are harmless.** Tag each async result with a request id; the reducer accepts it only in the state
  that is still waiting for that id (§7.2).
- **Logs read as a story.** `quoteStarted → back → quoteStarted → quoteSucceeded(2)` explains a bug report.
- **Tests do not render.** Feed events, assert states (both §7 versions were run this way for this doc).

### 6.4 Synchronisation

**Server → client.** In SATURN the server pushes "something changed" events and the client **invalidates** queries,
so the next render refetches (`useLiveUpdates.ts:78-80`). Push the *signal*, not the data: the cache stays the one owner.
Invalidation refetches only queries currently on screen. In TanStack terms, the default `refetchType` for `invalidateQueries`
is `'active'` (source: query-core 5.107.1 `queryClient.ts:510`, `filters?.refetchType ?? filters?.type ?? 'active'`; it matches the comment in `useLiveUpdates.ts:77`).

**Client → server.** Use mutations, then invalidate (or optimistic update + rollback, §3.5). Use idempotency keys
for creates that may be retried or cancelled. SATURN does this in `NewOrderPage.tsx:61-67`.

**Cross-tab.**

- The `storage` event "fires when another document that shares the same storage area … updates that storage area. The event is *not*
  fired on the window that made the change" (MDN). SATURN uses it to notice a sign-out in another tab (`store.ts:145-153`).
- `BroadcastChannel` lets "different documents (in different windows, tabs, frames or iframes) of the same origin" exchange
  messages; Baseline widely available since March 2022 (MDN). It is a cleaner channel for "invalidate X" than abusing storage.

```ts
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";

type TabMessage = { type: "signed-out" } | { type: "invalidate"; queryKey: readonly unknown[] };

const CHANNEL = "saturn";

/** Call from the tab that made the change. The sender does not receive its own message. */
export function broadcast(message: TabMessage): void {
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage(message);
  channel.close();
}

/** Mount once near the root. Other tabs react to sign-out and to changes made here. */
export function useCrossTabSync(onSignedOut: () => void): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (event: MessageEvent<TabMessage>) => {
      const msg = event.data;
      if (msg.type === "signed-out") onSignedOut();
      else void queryClient.invalidateQueries({ queryKey: msg.queryKey });
    };
    return () => channel.close(); // cleanup on unmount and before re-running
  }, [queryClient, onSignedOut]); // pass a stable onSignedOut (useCallback) or it re-subscribes each render
}
```

**Cleanup and stale closures in subscriptions.** Every subscription effect returns a cleanup (`removeEventListener`,
`channel.close()`, `controller.abort()`). If a callback is a dependency, it must be stable (`useCallback`) or the effect
resubscribes every render. `useSyncExternalStore` makes the same point: "If a different `subscribe` function is passed during a
re-render, React will re-subscribe". Its `getSnapshot` must return the same value while the store has not changed, or React loops
(react.dev *useSyncExternalStore*). Doc 02 §4.10 shows `useOnlineStatus` built on it.

### 6.5 Persistence

| Where | Survives | Shared | Good for | Not for |
|---|---|---|---|---|
| **URL** (path, search params) | Reload, back/forward, a pasted link | With anyone you send the link | Filters, sort, tab, selected record, page | Secrets; large drafts; things that should not be shareable |
| **`sessionStorage`** | Reload in the **same tab** | No | A long form's draft (recover after an accidental reload or a 401 redirect) | Anything another tab needs |
| **`localStorage`** | Reload, restart | All same-origin tabs (`storage` event) | Preferences (locale, density, sidebar), last-used location | Tokens if XSS is a concern (doc 04); large data |
| **Server** (user settings) | Devices, browsers | The user everywhere | Preferences that should follow the person | High-frequency UI state |
| **TanStack cache** | Navigation within the session (`gcTime` default 5 min after unused) | No | Server data | Anything the user typed |

URL state, type-checked (React Router 7 `useSearchParams`). The URL is user input: validate on read.

```ts
import { useSearchParams } from "react-router-dom";

const STAGES = ["all", "action", "shipping", "done"] as const;
type Stage = (typeof STAGES)[number];

function isStage(value: string | null): value is Stage {
  return value !== null && (STAGES as readonly string[]).includes(value);
}

/**
 * URL state: the filter lives in `?stage=`, so it survives reload, back/forward and
 * a pasted link. Parse and validate on read (the URL is user input); default when invalid.
 */
export function useStageParam(): [Stage, (next: Stage) => void] {
  const [params, setParams] = useSearchParams();
  const raw = params.get("stage");
  const stage: Stage = isStage(raw) ? raw : "all";
  const setStage = (next: Stage): void => {
    // Functional form: built from the latest params, so two quick updates do not overwrite each other.
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        if (next === "all") p.delete("stage");
        else p.set("stage", next);
        return p;
      },
      { replace: true }, // filter tweaks should not flood the history stack
    );
  };
  return [stage, setStage];
}
```

---

## 7. Worked example: a multi-step form, twice

### 7.1 The specification

A three-step "new order" flow, in the spirit of SATURN's `NewOrderPage`:

1. **Customer** (phone). **Next** only when valid.
2. **Address** (line, governorate). **Back**; **Review** only when valid.
3. **Review**: entering it **loads a shipping quote**. The quote can fail (**Retry**) and can be abandoned (**Back** aborts the request).
4. **Create order** submits with an **idempotency key**. While submitting, **Cancel** aborts the request and returns to the review.
   On failure: **Retry** (same key) or **Edit**. On success: done.

Required behaviour, which both versions satisfy:

- **Out-of-order responses are ignored.** Back during quoting, then Review again: the first quote's late answer must not
  appear. (Tested: the reducer ignores `quoteSucceeded` for request 1 while waiting for request 2.)
- **Cancel is honest.** Aborting `fetch` stops *waiting*; it does not prove the server did nothing. The idempotency key
  is **derived from the draft's content** (`keyFor`, like `NewOrderPage.tsx:61-67`): Retry, Cancel and even
  Cancel → Edit with no change → Review reuse it, so a resubmission cannot create a second order. Only edited content
  gets a new key. (Tested in the machine: same key on both submits after Cancel → Back → Review.)
- **Unmount cleans up.** Leaving the page aborts what is in flight, and no state update follows.
- **Reducers and guards stay pure.** Ids and keys are created in event handlers or actions, never in the reducer.

### 7.2 Version A: `useReducer` + discriminated union + `AbortController` (React 18)

Shared model (stand-ins for the API; `declare` marks functions whose bodies are out of scope):

```ts
// Shared by both versions of the worked example (§7).
export interface Draft {
  phone: string;
  line1: string;
  governorate: string;
}
export interface Quote {
  shippingMinor: number;
  etaDays: number;
}
export const emptyDraft: Draft = { phone: "", line1: "", governorate: "" };

export const customerValid = (d: Draft): boolean => d.phone.trim().length >= 10;
export const addressValid = (d: Draft): boolean => d.line1.trim() !== "" && d.governorate !== "";

/** Both calls take an AbortSignal; the order call also takes an idempotency key. */
export declare function fetchQuote(draft: Draft, signal: AbortSignal): Promise<Quote>;
export declare function createOrder(
  draft: Draft,
  idempotencyKey: string,
  signal: AbortSignal,
): Promise<{ orderId: string }>;

/** An idempotency key tied to the draft's content (same idea as SATURN NewOrderPage.tsx:61-67). */
export interface DraftKey {
  body: string;
  key: string;
}

/**
 * Same content → same key, so re-reviewing an unchanged draft (Cancel → Edit → Review → Create)
 * can never create a second order. A changed draft gets a new key. Impure (makes an id):
 * call it from an event handler or a machine action, never from a reducer.
 */
export function keyFor(previous: DraftKey | null, draft: Draft): DraftKey {
  const body = JSON.stringify(draft);
  return previous !== null && previous.body === body ? previous : { body, key: crypto.randomUUID() };
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong";
}
```

The reducer: a union of seven states and ten events. Every transition is listed, and every async result is checked against the
latest state and request id:

```ts
import { addressValid, customerValid, type Draft, type Quote } from "./m-wizard-model";

export type WizardState =
  | { status: "editing"; step: "customer" | "address"; draft: Draft }
  | { status: "quoting"; draft: Draft; key: string; requestId: number }
  | { status: "quoteFailed"; draft: Draft; key: string; error: string }
  | { status: "ready"; draft: Draft; key: string; quote: Quote; notice: string | null }
  | { status: "submitting"; draft: Draft; key: string; quote: Quote; requestId: number }
  | { status: "submitFailed"; draft: Draft; key: string; quote: Quote; error: string }
  | { status: "success"; orderId: string };

export type WizardAction =
  | { type: "fieldChanged"; field: keyof Draft; value: string }
  | { type: "next" } // customer → address
  | { type: "back" }
  // Impure values (ids, keys) are made in the event handler and passed in: reducers stay pure.
  | { type: "quoteStarted"; requestId: number; key: string }
  | { type: "quoteSucceeded"; requestId: number; quote: Quote }
  | { type: "quoteFailed"; requestId: number; error: string }
  | { type: "submitStarted"; requestId: number }
  | { type: "submitSucceeded"; requestId: number; orderId: string }
  | { type: "submitFailed"; requestId: number; error: string }
  | { type: "submitCancelled" };

export const initialWizard: WizardState = {
  status: "editing",
  step: "customer",
  draft: { phone: "", line1: "", governorate: "" },
};

/**
 * Every transition is listed here. An event that makes no sense in the current
 * state returns the same object (no re-render), which also drops late responses:
 * a result whose requestId is not the one we are waiting for is ignored.
 */
export function wizardReducer(state: WizardState, action: WizardAction): WizardState {
  switch (action.type) {
    case "fieldChanged":
      if (state.status !== "editing") return state;
      return { ...state, draft: { ...state.draft, [action.field]: action.value } };

    case "next":
      if (state.status === "editing" && state.step === "customer" && customerValid(state.draft)) {
        return { ...state, step: "address" };
      }
      return state;

    case "back":
      if (state.status === "editing" && state.step === "address") return { ...state, step: "customer" };
      if (state.status === "quoting" || state.status === "quoteFailed" || state.status === "ready" || state.status === "submitFailed") {
        return { status: "editing", step: "address", draft: state.draft };
      }
      return state; // not allowed while submitting: cancel first

    case "quoteStarted":
      if (state.status === "editing" && state.step === "address" && addressValid(state.draft)) {
        return { status: "quoting", draft: state.draft, key: action.key, requestId: action.requestId };
      }
      if (state.status === "quoteFailed") {
        return { status: "quoting", draft: state.draft, key: state.key, requestId: action.requestId }; // retry keeps the key
      }
      return state;

    case "quoteSucceeded":
      if (state.status !== "quoting" || state.requestId !== action.requestId) return state; // stale
      return { status: "ready", draft: state.draft, key: state.key, quote: action.quote, notice: null };

    case "quoteFailed":
      if (state.status !== "quoting" || state.requestId !== action.requestId) return state;
      return { status: "quoteFailed", draft: state.draft, key: state.key, error: action.error };

    case "submitStarted":
      if (state.status === "ready" || state.status === "submitFailed") {
        return { status: "submitting", draft: state.draft, key: state.key, quote: state.quote, requestId: action.requestId };
      }
      return state;

    case "submitSucceeded":
      if (state.status !== "submitting" || state.requestId !== action.requestId) return state;
      return { status: "success", orderId: action.orderId };

    case "submitFailed":
      if (state.status !== "submitting" || state.requestId !== action.requestId) return state;
      return { status: "submitFailed", draft: state.draft, key: state.key, quote: state.quote, error: action.error };

    case "submitCancelled":
      if (state.status !== "submitting") return state;
      return {
        status: "ready",
        draft: state.draft,
        key: state.key, // same key: if the server already created the order, a resubmit is not a duplicate
        quote: state.quote,
        notice: "Cancelled. If the order reached the server, submitting again will not create a second one.",
      };
  }
}
```

The component: handlers start requests, the reducer decides, and one ref holds the current `AbortController`:

```tsx
import { useEffect, useReducer, useRef, type ReactNode } from "react";
import { addressValid, createOrder, fetchQuote, keyFor, messageOf, type Draft, type DraftKey } from "./m-wizard-model";
import { initialWizard, wizardReducer, type WizardState } from "./n-wizard-reducer";

function announce(state: WizardState): string {
  switch (state.status) {
    case "quoting":
      return "Calculating shipping…";
    case "submitting":
      return "Creating the order…";
    case "success":
      return "Order created.";
    case "ready":
      return state.notice ?? "Shipping calculated. Review and submit.";
    default:
      return "";
  }
}

export function NewOrderWizard() {
  const [state, dispatch] = useReducer(wizardReducer, initialWizard);
  const controllerRef = useRef<AbortController | null>(null);
  const lastId = useRef(0);
  const draftKey = useRef<DraftKey | null>(null); // survives Back/Edit; changes only with the content
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Cleanup on unmount: abort whatever is in flight. (React 18 StrictMode runs this
  // cleanup once on the dev-only remount; nothing is in flight then, so it is harmless.)
  useEffect(() => () => controllerRef.current?.abort(), []);

  // Move focus to the new step's heading so keyboard and screen-reader users follow along.
  // Comparing with the previous step (not "skip the first run") stays correct under StrictMode.
  const stepKey = state.status === "editing" ? state.step : state.status;
  const prevStep = useRef(stepKey);
  useEffect(() => {
    if (prevStep.current === stepKey) return;
    prevStep.current = stepKey;
    headingRef.current?.focus();
  }, [stepKey]);

  /** Starts one request; aborts the previous one. Returns its id and signal. */
  function begin(): { id: number; signal: AbortSignal } {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    lastId.current += 1;
    return { id: lastId.current, signal: controller.signal };
  }

  function startQuote(draft: Draft, key: string): void {
    // Check before starting: the reducer would ignore an invalid "quoteStarted",
    // but the request would already be on its way.
    if (!addressValid(draft)) return;
    const { id, signal } = begin();
    dispatch({ type: "quoteStarted", requestId: id, key });
    // The continuation reads nothing from this render's `state` (it would be stale by then).
    // It only dispatches with its id; the reducer compares against the *latest* state.
    fetchQuote(draft, signal).then(
      (quote) => {
        if (!signal.aborted) dispatch({ type: "quoteSucceeded", requestId: id, quote });
      },
      (error: unknown) => {
        if (!signal.aborted) dispatch({ type: "quoteFailed", requestId: id, error: messageOf(error) });
      },
    );
  }

  function submit(draft: Draft, key: string): void {
    const { id, signal } = begin();
    dispatch({ type: "submitStarted", requestId: id });
    createOrder(draft, key, signal).then(
      ({ orderId }) => {
        if (!signal.aborted) dispatch({ type: "submitSucceeded", requestId: id, orderId });
      },
      (error: unknown) => {
        if (!signal.aborted) dispatch({ type: "submitFailed", requestId: id, error: messageOf(error) });
      },
    );
  }

  function cancelSubmit(): void {
    controllerRef.current?.abort(); // stops waiting; the server may still have done the work
    dispatch({ type: "submitCancelled" });
  }

  function back(): void {
    controllerRef.current?.abort(); // leaving "quoting" cancels the quote request
    dispatch({ type: "back" });
  }

  const field = (name: keyof Draft, label: string, draft: Draft) => (
    <label>
      {label}
      <input
        value={draft[name]}
        onChange={(e) => dispatch({ type: "fieldChanged", field: name, value: e.target.value })}
      />
    </label>
  );

  let body: ReactNode;
  switch (state.status) {
    case "editing":
      body =
        state.step === "customer" ? (
          <>
            {field("phone", "Phone", state.draft)}
            <button type="button" onClick={() => dispatch({ type: "next" })}>Next</button>
          </>
        ) : (
          <>
            {field("line1", "Address", state.draft)}
            {field("governorate", "Governorate", state.draft)}
            <button type="button" onClick={back}>Back</button>
            <button
              type="button"
              onClick={() => {
                draftKey.current = keyFor(draftKey.current, state.draft);
                startQuote(state.draft, draftKey.current.key);
              }}
            >
              Review
            </button>
          </>
        );
      break;
    case "quoting":
      body = <button type="button" onClick={back}>Back</button>;
      break;
    case "quoteFailed":
      body = (
        <>
          <p role="alert">Shipping could not be calculated: {state.error}</p>
          <button type="button" onClick={() => startQuote(state.draft, state.key)}>Retry</button>
          <button type="button" onClick={back}>Back</button>
        </>
      );
      break;
    case "ready":
    case "submitFailed":
      body = (
        <>
          <p>Shipping: {state.quote.shippingMinor / 100} EGP, {state.quote.etaDays} days</p>
          {state.status === "submitFailed" ? <p role="alert">Not created: {state.error}</p> : null}
          <button type="button" onClick={back}>Edit</button>
          <button type="button" onClick={() => submit(state.draft, state.key)}>
            {state.status === "submitFailed" ? "Retry" : "Create order"}
          </button>
        </>
      );
      break;
    case "submitting":
      // Not `disabled`: a disabled button drops keyboard focus. Cancel is the one action left.
      body = <button type="button" onClick={cancelSubmit}>Cancel</button>;
      break;
    case "success":
      body = <p>Order {state.orderId} created.</p>;
      break;
  }

  return (
    <section aria-busy={state.status === "quoting" || state.status === "submitting"}>
      <h2 ref={headingRef} tabIndex={-1}>
        {state.status === "editing" ? (state.step === "customer" ? "Customer" : "Address") : "Review"}
      </h2>
      {/* Always mounted, so screen readers register it before its text changes. */}
      <p role="status" aria-live="polite" className="sr-only">{announce(state)}</p>
      {body}
    </section>
  );
}
```

**Why it is correct, case by case:**

| Hazard | What could go wrong | Defence in this code |
|---|---|---|
| **Stale closure** | The `.then` callback runs after later renders; reading `state` there would read an old snapshot | The callback reads only its own `id` and `signal`; the **reducer** sees the latest state |
| **Out-of-order response** | Quote 1 arrives after quote 2 was requested | (1) `begin()` aborts request 1; (2) `if (!signal.aborted)` drops its result; (3) the reducer ignores a `requestId` it is not waiting for. Any one suffices; together they hold even if an API ignores the signal |
| **Cancel** | Late success after Cancel would jump to "success" | Cancel aborts and moves to `ready`; a late `submitSucceeded` fails the `status === "submitting"` check |
| **Duplicate order** | The server created the order but the response was lost or cancelled; or the user cancelled, went back, changed nothing and submitted again | The key comes from `keyFor(draftKey.current, draft)`: same content → same key, across Retry, Cancel and Back/Review. Only changed content gets a new key. The ref is outside the reducer, because making an id is impure |
| **Unmount** | A response arrives after the page is gone | The cleanup effect aborts; `signal.aborted` blocks the dispatch. (React 18 removed the "state update on an unmounted component" warning (unverified here), but blocking the dispatch keeps the code honest.) |
| **StrictMode (dev)** | React mounts, unmounts and remounts once; reducers run twice | The cleanup aborts nothing at mount; the reducer is pure, so the double call is harmless; the focus effect compares with the previous step instead of "skip first run" |
| **Request started for an invalid step** | The reducer ignores the action, but the fetch is already sent | `startQuote` checks `addressValid` before calling `begin()` |
| **Focus lost on submit** | A `disabled` button drops focus to `<body>` | While submitting, the only control is an enabled **Cancel** button; step headings receive focus on change |

**Why not start the requests in an effect keyed on `status`?** For the *read* (quote), an effect would also work: it
syncs with "being in `quoting`", and its cleanup aborts. For the *write*, an effect is wrong. In React 18 StrictMode development the
effect runs, is cleaned up and runs again, so the POST would be **sent twice** (the first aborted only on the client). User
actions belong in event handlers (react.dev, *You Might Not Need an Effect*).

### 7.3 Version B: XState v5 statechart

The same behaviour as a statechart. `review` is a **parent state**: its `Back` covers all three children. The invoked actors are
**stopped** whenever their state is exited, and their signals are aborted (source, not docs: xstate 5.33.5).

```mermaid
stateDiagram-v2
  [*] --> customer
  customer --> address: NEXT [customerValid]
  address --> customer: BACK
  address --> review: NEXT [addressValid] / keyForDraft
  state review {
    [*] --> quoting
    quoting --> ready: done(quote)
    quoting --> quoteFailed: error
    quoteFailed --> quoting: RETRY
  }
  review --> address: BACK (aborts quote)
  ready --> submitting: SUBMIT
  submitting --> done: done(orderId)
  submitting --> submitFailed: error
  submitting --> ready: CANCEL (aborts, keeps key)
  submitFailed --> submitting: RETRY (same key)
  submitFailed --> address: BACK
  done --> [*]
```

```ts
import { assign, fromPromise, setup } from "xstate";
import {
  addressValid,
  createOrder,
  customerValid,
  emptyDraft,
  fetchQuote,
  keyFor,
  messageOf,
  type Draft,
  type DraftKey,
  type Quote,
} from "./m-wizard-model";

export const wizardMachine = setup({
  types: {
    context: {} as {
      draft: Draft;
      draftKey: DraftKey | null; // { body, key }: the key follows the draft's content
      quote: Quote | null;
      orderId: string | null;
      error: string | null;
      notice: string | null;
    },
    events: {} as
      | { type: "FIELD_CHANGED"; field: keyof Draft; value: string }
      | { type: "NEXT" }
      | { type: "BACK" }
      | { type: "RETRY" }
      | { type: "SUBMIT" }
      | { type: "CANCEL" },
  },
  actors: {
    // XState passes an AbortSignal. It is aborted when the actor stops, i.e. when the state that
    // invoked it is exited (BACK, CANCEL) or the component unmounts (source finding, not in the docs).
    quote: fromPromise<Quote, { draft: Draft }>(({ input, signal }) => fetchQuote(input.draft, signal)),
    submit: fromPromise<{ orderId: string }, { draft: Draft; key: string }>(({ input, signal }) =>
      createOrder(input.draft, input.key, signal),
    ),
  },
  guards: {
    customerValid: ({ context }) => customerValid(context.draft),
    addressValid: ({ context }) => addressValid(context.draft),
  },
  actions: {
    setField: assign({
      draft: ({ context, event }) =>
        event.type === "FIELD_CHANGED" ? { ...context.draft, [event.field]: event.value } : context.draft,
    }),
    // Same draft content → same key; edited content → new key. Run on the address → review
    // transition, not as `review`'s entry action, so CANCEL (which re-enters `review`) never touches it.
    keyForDraft: assign({
      draftKey: ({ context }) => keyFor(context.draftKey, context.draft),
      notice: null,
    }),
    clearError: assign({ error: null }),
  },
}).createMachine({
  id: "wizard",
  initial: "customer",
  context: { draft: emptyDraft, draftKey: null, quote: null, orderId: null, error: null, notice: null },
  states: {
    customer: {
      on: {
        FIELD_CHANGED: { actions: "setField" },
        NEXT: { guard: "customerValid", target: "address" },
      },
    },
    address: {
      on: {
        FIELD_CHANGED: { actions: "setField" },
        BACK: "customer",
        NEXT: { guard: "addressValid", target: "review", actions: "keyForDraft" },
      },
    },
    // Hierarchical (compound) state: BACK is declared once and applies to every child.
    review: {
      initial: "quoting",
      on: { BACK: { target: "address", actions: "clearError" } },
      states: {
        quoting: {
          invoke: {
            src: "quote",
            input: ({ context }) => ({ draft: context.draft }),
            onDone: { target: "ready", actions: assign({ quote: ({ event }) => event.output }) },
            onError: { target: "quoteFailed", actions: assign({ error: ({ event }) => messageOf(event.error) }) },
          },
        },
        quoteFailed: {
          on: { RETRY: { target: "quoting", actions: "clearError" } },
        },
        ready: {
          on: { SUBMIT: { target: "#wizard.submitting", actions: assign({ notice: null }) } },
        },
      },
    },
    submitting: {
      invoke: {
        src: "submit",
        input: ({ context }) => ({ draft: context.draft, key: context.draftKey?.key ?? "" }),
        onDone: { target: "done", actions: assign({ orderId: ({ event }) => event.output.orderId }) },
        onError: { target: "submitFailed", actions: assign({ error: ({ event }) => messageOf(event.error) }) },
      },
      on: {
        // Exiting `submitting` stops the invoked actor, which aborts its signal.
        CANCEL: {
          target: "review.ready",
          actions: assign({
            notice: "Cancelled. If the order reached the server, submitting again will not create a second one.",
          }),
        },
      },
    },
    submitFailed: {
      on: {
        RETRY: { target: "submitting", actions: "clearError" }, // same key → safe retry
        BACK: { target: "address", actions: "clearError" },
      },
    },
    done: { type: "final" },
  },
});
```

```tsx
import { useMachine } from "@xstate/react";
import type { ReactNode } from "react";
import { wizardMachine } from "./p-wizard-machine";
import type { Draft } from "./m-wizard-model";

export function NewOrderWizardMachine() {
  // The machine is defined at module scope; useMachine starts one actor per mount
  // and stops it on unmount (which aborts any invoked promise).
  const [snapshot, send] = useMachine(wizardMachine);
  const { draft, quote, error, notice, orderId } = snapshot.context;

  const field = (name: keyof Draft, label: string) => (
    <label>
      {label}
      <input value={draft[name]} onChange={(e) => send({ type: "FIELD_CHANGED", field: name, value: e.target.value })} />
    </label>
  );

  let body: ReactNode = null;
  if (snapshot.matches("customer")) {
    body = (
      <>
        {field("phone", "Phone")}
        {/* can() asks the machine whether NEXT would be taken (guards included). */}
        <button type="button" aria-disabled={!snapshot.can({ type: "NEXT" })} onClick={() => send({ type: "NEXT" })}>
          Next
        </button>
      </>
    );
  } else if (snapshot.matches("address")) {
    body = (
      <>
        {field("line1", "Address")}
        {field("governorate", "Governorate")}
        <button type="button" onClick={() => send({ type: "BACK" })}>Back</button>
        <button type="button" onClick={() => send({ type: "NEXT" })}>Review</button>
      </>
    );
  } else if (snapshot.matches({ review: "quoting" })) {
    body = <button type="button" onClick={() => send({ type: "BACK" })}>Back</button>;
  } else if (snapshot.matches({ review: "quoteFailed" })) {
    body = (
      <>
        <p role="alert">Shipping could not be calculated: {error}</p>
        <button type="button" onClick={() => send({ type: "RETRY" })}>Retry</button>
        <button type="button" onClick={() => send({ type: "BACK" })}>Back</button>
      </>
    );
  } else if (snapshot.matches({ review: "ready" }) || snapshot.matches("submitFailed")) {
    const failed = snapshot.matches("submitFailed");
    body = (
      <>
        {quote ? <p>Shipping: {quote.shippingMinor / 100} EGP, {quote.etaDays} days</p> : null}
        {failed ? <p role="alert">Not created: {error}</p> : null}
        <button type="button" onClick={() => send({ type: "BACK" })}>Edit</button>
        <button type="button" onClick={() => send({ type: failed ? "RETRY" : "SUBMIT" })}>
          {failed ? "Retry" : "Create order"}
        </button>
      </>
    );
  } else if (snapshot.matches("submitting")) {
    body = <button type="button" onClick={() => send({ type: "CANCEL" })}>Cancel</button>;
  } else if (snapshot.matches("done")) {
    body = <p>Order {orderId} created.</p>;
  }

  const status = snapshot.matches({ review: "quoting" })
    ? "Calculating shipping…"
    : snapshot.matches("submitting")
      ? "Creating the order…"
      : snapshot.matches("done")
        ? "Order created."
        : (notice ?? "");

  return (
    <section aria-busy={snapshot.matches({ review: "quoting" }) || snapshot.matches("submitting")}>
      <p role="status" aria-live="polite" className="sr-only">{status}</p>
      {body}
    </section>
  );
}
```

Notes specific to the machine:

- **The key follows the content.** `keyForDraft` keeps `draftKey` when `JSON.stringify(draft)` is unchanged, so Cancel → Back →
  Review → Create reuses the key. It runs on the `address → review` transition, not as `review`'s entry action, because `CANCEL`
  re-enters `review` and should not touch the key at all.
- **No request ids.** XState discards the output of an actor whose state was exited. That covers the out-of-order case
  without bookkeeping.
- **Testing without React.** `wizardMachine.provide({ actors: { quote: …, submit: … } })` swaps in fakes. For this doc the
  machine was driven with `createActor(...)`: Cancel aborted the signal once, `{review: "ready"}` followed, and after
  Back → Review with no edit the next submit reused the key; `keyFor` gave a new key only for edited content.
- The XState component omits the heading-focus effect of version A for brevity. Add the same `prevStep` pattern keyed on
  `JSON.stringify(snapshot.value)` to get parity.

### 7.4 Comparison

| Aspect | A: `useReducer` + union | B: XState v5 |
|---|---|---|
| Dependencies | None | `xstate`, `@xstate/react` |
| Lines (this example, model excluded) | Reducer ≈ 95, component ≈ 170 | Machine ≈ 120, component ≈ 80 |
| Impossible states | Prevented by the union | Prevented by finite states + typed context (context fields are nullable, e.g. `quote: Quote \| null`, so some checks move to render) |
| Impossible transitions | Hand-written `if`s per action | Declared: an event not listed in the current state is ignored |
| Async + cancel | Hand-written: `AbortController` ref, request ids, unmount effect | Built-in: invoked actor gets a `signal`, aborted on exit/unmount; late output discarded |
| Shared transitions | Repeated per state (`back` lists four statuses) | Declared once on the parent (`review.on.BACK`) |
| "Is this action allowed?" | Write a helper | `snapshot.can(event)` |
| Visualisation | Write the diagram by hand | The config *is* the diagram (stately.ai tooling) |
| Testing | Pure reducer: feed actions, assert states | Pure machine: `createActor`, `provide` fake actors |
| Learning cost for the team | Low (React only) | Medium (statechart vocabulary) |
| **Fit for SATURN today** | **Recommended**: no new dependency, matches existing code style | Worth it only if several flows (returns, Bosta pickup, onboarding) grow similar rules |

---

## 8. Decision table: which state goes where

| The state is… | Put it in | Example (SATURN) | Why not elsewhere |
|---|---|---|---|
| Server data (lists, records, counts) | **TanStack Query cache** | `["order", id]` | A copy in `useState` or a store goes stale and has two owners |
| Status of a read | **Derived** from the query (`queryView`, §3.3) | Table skeleton/error/empty | Storing `isLoading` duplicates TanStack |
| Status of a write | **`useMutation`** (`isPending`, `variables`, `error`) | Validate order | A local `submitting` flag drifts from the real request |
| Filters, sort, tab, page, selected record id | **URL** (search params / path) | `/orders?stage=&q=` | Lost on reload; not shareable; Back does not work |
| One component's toggle, input text, hover | **Local `useState`** | `SyncFab` `open` | Lifting it re-renders more of the tree for nothing |
| Several related values with rules | **Local `useReducer`** (union) | Order-detail dialogs (§4.3) | Booleans create impossible states |
| Shared by siblings | **Lift** to the nearest common parent | Orders page `selected` → bulk bar | Context or a store is overkill for two children |
| Needed by a deep subtree, changes rarely | **Context** (+ reducer) | Locale, session, toasts | Prop drilling through many levels |
| Needed app-wide by many components, changes often, needs selectors | **External store** (Zustand / RTK), *if adopted* | Density, sidebar, palette (today: Context or localStorage) | Context re-renders every consumer |
| A form's fields, dirty/touched, validation | **Local state, or a form library** (doc 07) | `draft` + `validateOrderDraft()` | Global stores for drafts leak between screens |
| A multi-step process with async, retry, cancel | **Reducer + union**, or a **statechart** if large | §7 | Booleans + effects race |
| Preferences | **localStorage** (+ Context/store), or server settings | `saturn.locale`, sidebar sections | URL (not shareable intent), memory (lost on reload) |
| A draft that must survive a reload or re-login | **sessionStorage**, keyed by screen | (missing: new order, §10 F9) | localStorage leaks it to other tabs and later sessions |
| Session / identity | **Query cache** (`["session"]`) + token in storage | `lib/auth/store.ts` | A second "user" store drifts from `/v1/auth/me` |
| Connectivity | **One external source** (`useSyncExternalStore` over `online`/`offline`, or TanStack `onlineManager`) | `OfflineBanner` | Several listeners can disagree |

---

## 9. Comparison tables

### 9.1 State tools

| Tool | Scope | Selectors | Async built in | DevTools | Persistence | Dependency | SATURN |
|---|---|---|---|---|---|---|---|
| `useState` | Component | — | No | React DevTools | Manual | None | Used everywhere |
| `useReducer` | Component | — | No (effects/handlers) | React DevTools | Manual | None | Not used |
| Context | Subtree | No (split contexts) | No | React DevTools | Manual | None | i18n, toasts |
| `useSyncExternalStore` | Any external source | Via `getSnapshot` | No | — | The source's own | None | Not used (doc 02 suggests it) |
| Zustand | App | Yes | Plain async actions | Middleware | `persist` middleware | Yes | Not used |
| Redux Toolkit | App | Yes | Thunks; RTK Query | Excellent | Add-ons | Yes | Not used |
| XState v5 | Component, subtree, or app (actors) | `useSelector` | Invoked actors with `signal` | Stately inspector | Snapshot persistence | Yes | Not used |
| TanStack Query | Server state | `select` | Yes (cache, retry, dedupe) | Query DevTools | Persisters (add-on) | Yes | **Core** |

### 9.2 Ways to model a status

| Model | Impossible states | Impossible transitions | Effort | When |
|---|---|---|---|---|
| Independent booleans | Possible (2ⁿ) | Possible | Lowest | Never for more than one flag per process |
| One string enum `status` | Prevented | Possible | Low | Two to four states, no per-state data |
| Discriminated union | Prevented, with per-state data | Possible | Low–medium | Default for async UI state |
| Union + reducer | Prevented | Guarded per action | Medium | Flows with rules, late responses |
| Statechart | Prevented | Declared | Medium–high | Nested or parallel flows, many events |

---

## 10. In SATURN

> **Status:** F1 and F2 below were fixed in SATURN **v1.7** (`ProtectedRoute` now shows a Retry screen when the session check fails with a network error or 5xx; `DataTable`/`OrdersTable` keep rows and show a `StaleDataNotice` on a refresh error). This section describes the code **before** v1.7.

Files read for this section (under `saturn/apps/web/src/`): `app/providers.tsx`, `lib/auth/store.ts`,
`lib/api/client.ts`, `lib/api/problem-message.ts`, `layout/ProtectedRoute.tsx`, `layout/AppShell.tsx`,
`layout/OfflineBanner.tsx`, `layout/SyncFab.tsx`, `lib/realtime/useLiveUpdates.ts`, `lib/realtime/useActivityToasts.ts`,
`components/LoadErrorNotifier.tsx`, `components/ui/DataTable.tsx`, `components/ui/ErrorState.tsx`,
`components/ui/EmptyState.tsx`, `components/ui/Button.tsx`, `pages/auth/LoginPage.tsx`, `pages/orders/OrdersPage.tsx`,
`pages/orders/OrdersTable.tsx`, `pages/orders/OrdersBulkBar.tsx`, `pages/orders/OrderDetailPage.tsx`,
`pages/orders/NewOrderPage.tsx`, `pages/orders/order-draft.ts`, `pages/products/ProductsPage.tsx`. Library behaviour was checked in
`node_modules/.pnpm/@tanstack+query-core@5.107.1`. **Nothing was run in a browser.** Findings marked *(by reading)*
follow from the code and the library source but were not reproduced.

### 10.1 What SATURN represents well

| State | Where | Note |
|---|---|---|
| Loading, error, empty ladder | `DataTable.tsx:71-125`, `OrdersTable.tsx:124-170`; `ErrorState.tsx:26-65` (`role="alert"`, translated problem, 5xx reference, Retry) | Good shapes; see F2/F3 for the order of checks |
| Not found | `OrderDetailPage.tsx:117-139`: own view, and `retry` skips 404 (`:61-64`) | Good model for 403 |
| 401 → sign in | `client.ts:253-259` (any 401 except login) → `store.ts:61-67` clears the session, reloads to `/login`; `store.ts:96-107` keeps the session on 5xx/network | Correct separation of 401; see F1 |
| Cross-tab sign-out | `store.ts:145-153` invalidates `["session"]` on the `storage` event | Correct: it fires only in *other* tabs (MDN) |
| No retry on 4xx; first-load failures always visible | `providers.tsx:46-50`, `:58-60` + `LoadErrorNotifier.tsx` | Good; the notifier couples through the DOM (F7) |
| Derived state | `NewOrderPage.tsx:48-59` (`errors`, `hasErrors`), `SyncFab.tsx:93` (`running`) | "Don't store what you can compute" |
| Idempotent create | `NewOrderPage.tsx:46`, `:61-67`: a key per distinct payload, reused on retry | The rule §7 follows |
| Subscriptions and pending markers | `useActivityToasts.ts:35-41`, `:72` (latest-ref + stable callback); `useLiveUpdates.ts:131-136` (cleanup); `OrderDetailPage.tsx:214-217` (spinner via mutation `variables`); `SyncFab.tsx:124-136` (per-step partial status) | Done right |

### 10.2 Findings: missed or conflated states

**F1. (High) "Server unavailable at boot" is treated as "signed out", which can redirect in a loop *(by reading)*.**
`useSession()` returns `session: query.data ?? null` and `isLoading` (`store.ts:155-158`). If `GET /v1/auth/me` fails
with a network error or a 5xx, `fetchSession` rethrows (`store.ts:106`) and the query ends in `status: "error"` with no data. That
reads as `session === null`, so `ProtectedRoute` redirects to `/login` (`ProtectedRoute.tsx:37-39`). The token is still stored,
so `LoginCard` redirects back to `/` (`LoginPage.tsx:171-173`). Each new `useSession` observer refetches a query in
error on mount (`retryOnMount` defaults to `true`; `fetchState` resets it to `pending`). The likely result while the API is down
(a deploy, a phone with a weak signal) is a splash ↔ login ping-pong, one request per hop, instead of "Can't reach SATURN, Retry".
*Fix:* make the session a union, `checking | signedIn | signedOut | unavailable`, and give `ProtectedRoute` an
`unavailable` view with Retry. This is the "Session" region of §6.1.

**F2. (High) A failed background refetch or "load more" replaces a working list with an error.**
`DataTable` checks `state.isError` before rows (`DataTable.tsx:107`), and so does `OrdersTable` (`OrdersTable.tsx:155`).
In v5, `isError` is also true when data exists (`isRefetchError`) and when `fetchNextPage` fails (`isFetchNextPageError = isError &&
forward`, query-core source). SATURN refetches visible queries on **every** live "changed" event (`useLiveUpdates.ts:78-80`). So one
5xx during a deploy turns a page of 200 loaded orders into an error box, and a failed "load more" does the same
(`OrdersPage.tsx:221-224` passes `isError` straight through). `OrderDetailPage` shows the mixed version: the header still renders
`detail` (`:140-233`) while the body is replaced by `ErrorState` (`:247-251`).
*Fix:* check for data first (`queryView`, §3.3). Show `isRefetchError` as an inline "could not refresh · Retry" above the rows, and
`isFetchNextPageError` in the footer next to "Load more".

**F3. (High) Offline first load and idle queries both read as "empty" *(by reading)*.**
With `networkMode: 'online'` (default), a query started while TanStack believes it is offline is **paused**: `isLoading` is
`false` (because `isFetching` is `false`) and `isError` is `false`. `DataTable` then falls through to `EmptyState`
(`DataTable.tsx:117`), so the screen says "nothing here" while the truth is "waiting for the network". `LoadErrorNotifier` stays
silent because no error happened. The same fall-through applies to a disabled (`enabled: false`) query
(`status: pending, fetchStatus: idle`). `ProductsPage.tsx:455` works around this for one case:
`filtered.isLoading && filtered.fetchStatus !== "idle"` (the second half is always true when `isLoading` is, so it is
redundant). Note also that TanStack's `onlineManager` starts as online (`#online = true` in `onlineManager.ts`) and only learns
of offline from the `offline` event. A page opened with no network will fail with a network error rather than pause.
*Fix:* `queryView` distinguishes `idle`, `offline-waiting` and `empty`.

**F4. (Medium) "Forbidden" is not a distinct state in data views.**
The route guard shows "no access" with `EmptyState` (`AppShell.tsx:143-150`), i.e. `role="status"` and empty-state styling. A
403 from a *query* (permission revoked mid-session, or a gated panel whose query still runs, doc 02 §8.5) goes to `ErrorState`
with a **Retry** button (`ErrorState.tsx:60-64`), although the global retry policy already knows that 4xx "will not change on a
retry" (`providers.tsx:56-60`). `describeProblem` has no 403 case (`problem-message.ts:23-37`): an Arabic reader gets the
generic error title unless the server sent a known problem `type`.
*Fix:* a `ForbiddenState` component (heading, what is missing, who can grant it, no Retry), used by both the guard and `queryView`.
Doc 04 owns the wording and the permission model.

**F5. (Medium) Boolean clusters that should be one union.**
`OrderDetailPage.tsx:48-55`: four `*Open` booleans (16 combinations, 5 valid) plus `cancelNote` and `validationResult`, which belong to one
dialog each. `cancelNote` is only reset on success (`:78`). Cancel the dialog, reopen it, and the old note is still there. The remodel is
§4.3. Also, while one transition is pending, the other transition buttons stay enabled (`:210-221`), so two status changes can be
fired at once. Add `scope: { id: "order-" + id }` to the mutation to serialise them ("Mutations sharing the same `scope.id` run serially"), or disable siblings while `transitionMutation.isPending`.

**F6. (Medium) Partial success loses *which* items failed.**
`OrdersBulkBar.tsx:26-53` runs items one by one and counts `ok/held/skipped`. Then it shows a toast and calls `onDone()`, which clears
the selection (`:53`), so the failed orders cannot be retried. The loop is not cancellable and keeps running after the bar unmounts.
*Fix:* keep per-item results in a reducer (`{ id, outcome }[]`), leave the failed ids selected with "Retry failed", and abort
through an `AbortController` checked between items.

**F7. (Low) "Is an error already shown?" is decided by a DOM query and a timer.**
`LoadErrorNotifier.tsx:33-35` waits 400 ms, then checks `document.querySelector("[data-error-state]")` to avoid a duplicate toast.
It works, but it couples state to the DOM. A page that shows an error some other way would get a toast as well, and a slow render could
miss the check. With `queryView`, each page knows whether it renders a blocking error. The cache-level toast could then be limited to
queries marked with `meta` (for example `meta: { silentLoadError: true }`).

**F8. (Low) Background fetching and placeholder data are invisible.**
Apart from `isFetchingNextPage` (orders and customers "load more"), no screen reads `isFetching`, `isRefetching` or `isPlaceholderData` (repository grep). Six queries use `placeholderData`
(`OrdersPage.tsx:74`, `ProductsPage.tsx:428`, `ProductSalesPanel.tsx:25`, `SalesOverview.tsx:40,47`,
`ProductPerformanceSection.tsx:32`). For example, `ProductsPage` shows the previous search's rows as if they were the answer to the
new term. On the orders page the summary keeps previous data (`OrdersPage.tsx:71-75`) but the infinite list does not
(`:76-82`), so after a range change the counters show the **old** range above a skeleton for the new one.
*Fix:* dim placeholder rows (`isPlaceholderData`), and give both orders queries the same policy.

**F9. (Low) Drafts are lost on 401 and reload.**
`NewOrderPage`'s `draft` is plain `useState` (`:43`). A 401 handler does `window.location.assign("/login")` (`store.ts:65`), a full
reload, so a half-typed order is gone. `serverError` (`:45`) also duplicates `mutation.error`. It could be derived, using
`mutation.reset()` on edit.
*Fix:* persist the draft in `sessionStorage` under a per-screen key, cleared on success. Doc 07 owns the pattern.

**F10. (Low) Query functions ignore TanStack's `AbortSignal`.**
`apiFetch` accepts `signal` (`client.ts:77`, `:229-231`), but no `lib/api/*` function forwards one, and no `queryFn` passes it.
Superseded searches (customer picker, products search) run to completion. This is **not** a correctness bug, because results land under
their own key (§3.3). It is wasted bandwidth and server work.

**F11. (Low) Two sources for "offline" and a disabled-button focus drop.**
`OfflineBanner.tsx:8-19` keeps its own `online` state; TanStack keeps another. They usually agree, because both listen to the same
events, but the banner's `useState(() => navigator.onLine)` and TanStack's "assume online" start differently. Prefer one hook
(`useSyncExternalStore`, doc 02). Separately, `Button` turns `loading` into `disabled` (`Button.tsx:63-64`), so the focused submit
button loses keyboard focus while submitting. Consider `aria-disabled` + ignoring clicks while loading (doc 07, doc 10).

### 10.3 Ranked recommendations for Phase B (need owner approval; no code changed here)

| # | Change | Files | Fixes | Effort |
|---|---|---|---|---|
| R1 | Session as a union (`checking / signedIn / signedOut / unavailable`) and an "unavailable, Retry" boot view | `lib/auth/store.ts`, `layout/ProtectedRoute.tsx`, `pages/auth/LoginPage.tsx` | F1 | S |
| R2 | `queryView()` + `QueryBoundary`, used by `DataTable` and `OrdersTable` (keep data on refetch error, footer error for load-more, idle/offline/forbidden branches) | new `lib/query-view.ts`, `components/ui/DataTable.tsx`, `pages/orders/OrdersTable.tsx`, `OrderDetailPage.tsx` | F2, F3, F4 (part) | M |
| R3 | `ForbiddenState` component; 403 without Retry; translated 403 text | `components/ui/`, `layout/AppShell.tsx`, `lib/api/problem-message.ts` | F4 | S |
| R4 | Dialog reducer for the order detail; `scope` on transition mutations | `pages/orders/OrderDetailPage.tsx` | F5 | S |
| R5 | Bulk actions keep per-item results, retry failed, cancellable | `pages/orders/OrdersBulkBar.tsx` | F6 | S |
| R6 | Dim placeholder data; align the two orders queries | the six files in F8 | F8 | XS |
| R7 | Forward `signal` from `queryFn` to `apiFetch` in `lib/api/*` | `lib/api/*.ts` | F10 | S (mechanical) |
| R8 | One connectivity hook; `OfflineBanner` with an always-mounted region (doc 02 R2) | `layout/OfflineBanner.tsx`, new hook | F11 | XS |
| R9 | `sessionStorage` draft for new order (and other long forms) | `pages/orders/NewOrderPage.tsx` (doc 07) | F9 | S |
| R10 | Replace the DOM-query in `LoadErrorNotifier` with `meta`-driven decisions | `components/LoadErrorNotifier.tsx`, `app/providers.tsx` | F7 | S |
| — | **Not recommended now:** adding Zustand, Redux Toolkit or XState. SATURN's client state is small; TanStack already owns server state. Revisit XState if several flows grow §7-like rules. | — | — | — |

---

## 11. Pitfalls checklist

- [ ] **Checking `isError` before `data`** in a view that refetches. A background error wipes good data. Use `isLoadingError` / data-first.
- [ ] **Treating `!isLoading && !data` as empty.** It may be idle (disabled) or paused (offline).
- [ ] **Using TanStack v4 meanings** (*Migrating to TanStack Query v5*): the `loading` status is now `pending` and old `isLoading` is now `isPending`; the new `isLoading` is `isPending && isFetching`. The `keepPreviousData: true` option and `isPreviousData` were removed: use `placeholderData: keepPreviousData` and `isPlaceholderData`. `cacheTime` → `gcTime`, `useErrorBoundary` → `throwOnError`. `onSuccess`/`onError`/`onSettled` were removed from queries (kept for mutations).
- [ ] **Two or more booleans for one process.** Use a `status` union; derive the flags.
- [ ] **Storing derived values** (`filteredRows`, `isValid`, `total`) in state, synced with an effect.
- [ ] **Copying server data into `useState`/a store** instead of editing a draft keyed by the record id.
- [ ] **Reading `state` inside an async continuation.** It is the snapshot of an old render; dispatch an event and let the reducer read the latest state.
- [ ] **No guard against late responses** in hand-written fetching. Use request ids, `AbortController`, or the `ignore` flag (react.dev).
- [ ] **Sending writes from effects.** StrictMode development runs them twice; user actions go in event handlers.
- [ ] **Cancel that pretends nothing happened.** Abort stops waiting, not the server; use idempotency keys.
- [ ] **Impure reducers or guards** (`Date.now()`, `crypto.randomUUID()`, `fetch` inside). Pass the values in actions.
- [ ] **Unstable callbacks in subscription effects** (`[onEvent]` with an inline function) cause a reconnect every render.
- [ ] **Per-call `mutate(v, { onSuccess })` for cache work.** It does not run if the component unmounted.
- [ ] **Retry offered for 403/404/409.** Retrying cannot change them.
- [ ] **401 and 403 handled the same way.** A sign-in redirect for 403 loops; an error box for 401 strands the user.
- [ ] **Live region mounted with its message**, or an alert for every background refresh.
- [ ] **`disabled` on the focused control while submitting.** Focus falls to `<body>`.
- [ ] **Filters in component state.** Put them in the URL, and validate them on read.
- [ ] **Context for fast-changing values read by many components.** Split it or use selectors.
- [ ] **A second cache** (RTK Query or a store) holding the same server data as TanStack Query.

---

## 12. Sources

All fetched for this document on 2026-12-12 unless marked. Library behaviour that the pages did not state was checked in the installed
source (named inline).

**React (react.dev)**
- Choosing the State Structure: https://react.dev/learn/choosing-the-state-structure
- useState: https://react.dev/reference/react/useState
- useReducer: https://react.dev/reference/react/useReducer
- Scaling Up with Reducer and Context: https://react.dev/learn/scaling-up-with-reducer-and-context
- useSyncExternalStore: https://react.dev/reference/react/useSyncExternalStore
- You Might Not Need an Effect: https://react.dev/learn/you-might-not-need-an-effect

**TanStack Query v5 (tanstack.com)**
- useQuery reference: https://tanstack.com/query/latest/docs/framework/react/reference/useQuery
- Queries guide (status vs fetchStatus): https://tanstack.com/query/latest/docs/framework/react/guides/queries
- Paginated Queries (`keepPreviousData`, `isPlaceholderData`): https://tanstack.com/query/latest/docs/framework/react/guides/paginated-queries
- Optimistic Updates: https://tanstack.com/query/latest/docs/framework/react/guides/optimistic-updates
- Query Cancellation: https://tanstack.com/query/latest/docs/framework/react/guides/query-cancellation
- Network Mode: https://tanstack.com/query/latest/docs/framework/react/guides/network-mode
- useInfiniteQuery reference: https://tanstack.com/query/latest/docs/framework/react/reference/useInfiniteQuery
- useMutation reference: https://tanstack.com/query/latest/docs/framework/react/reference/useMutation
- useSuspenseQuery reference: https://tanstack.com/query/latest/docs/framework/react/reference/useSuspenseQuery
- Migrating to TanStack Query v5: https://tanstack.com/query/latest/docs/framework/react/guides/migrating-to-v5
- Source checked: `@tanstack/query-core` 5.107.1 (`queryObserver.ts`, `infiniteQueryObserver.ts`, `query.ts`, `onlineManager.ts`, `types.ts`)

**XState v5 (stately.ai)**
- setup: https://stately.ai/docs/setup
- @xstate/react: https://stately.ai/docs/xstate-react
- Invoke: https://stately.ai/docs/invoke
- Promise actors: https://stately.ai/docs/promise-actors
- Parent states: https://stately.ai/docs/parent-states
- Parallel states: https://stately.ai/docs/parallel-states
- Guards: https://stately.ai/docs/guards
- Migrating from v4 to v5: https://stately.ai/docs/migration
- Source checked: `xstate` 5.33.5 (`fromPromise` aborts its `AbortController` on `XSTATE_STOP`)

**Zustand (zustand.docs.pmnd.rs)**
- Introduction: https://zustand.docs.pmnd.rs/learn/getting-started/introduction
- Advanced TypeScript (curried `create<T>()`): https://zustand.docs.pmnd.rs/learn/guides/advanced-typescript.html
- Prevent re-renders with useShallow: https://zustand.docs.pmnd.rs/learn/guides/prevent-rerenders-with-use-shallow.html
- persist middleware: https://zustand.docs.pmnd.rs/reference/middlewares/persist.html

**Redux Toolkit**
- Getting Started with Redux Toolkit: https://redux.js.org/toolkit/introduction/getting-started (redirected from redux-toolkit.js.org)

**MDN**
- AbortController: https://developer.mozilla.org/en-US/docs/Web/API/AbortController
- AbortController.abort(): https://developer.mozilla.org/en-US/docs/Web/API/AbortController/abort
- Window `storage` event: https://developer.mozilla.org/en-US/docs/Web/API/Window/storage_event
- BroadcastChannel: https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel
- ARIA live regions (via doc 02): https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Guides/Live_regions

**Unverified claims in this document**
- Which TanStack Query 5.x release added the `context` argument to `onMutate` (unverified).
- F1 (boot redirect loop) and F3 (offline reads as empty) are derived from code and library source, not reproduced in a browser.
- That `fetch` rejects with the abort reason (an `AbortError` `DOMException` by default): MDN's `abort()` page gives the default reason; the rejection behaviour is from the `AbortSignal` examples it links (not fetched) (unverified).

**Type-checking.** Every non-fragment code block (`a`–`q` in the scratch folder) was compiled with `tsc` 5.9.3 under SATURN's
strict options (`strict`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`,
`noFallthroughCasesInSwitch`) against React 18.3 types, `@tanstack/react-query` 5.107.1, `react-router-dom` 7, `zustand` 5.1.0,
`@reduxjs/toolkit` 2.16.0, `xstate` 5.33.5 and `@xstate/react` 6.1.0. The worked example's reducer and machine were also executed
with fake APIs (stale response ignored, Cancel aborts, an unchanged draft reuses the key after Cancel → Back → Review, an edited one gets a new key, late success after Cancel ignored).
