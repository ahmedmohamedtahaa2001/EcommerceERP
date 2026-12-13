# 05. Routing and Navigation Architecture

Status: Phase A research (no application code changed). Owner: UI architecture research, Batch 3.

## 0. Purpose and related documents

This document answers one question for a page-based console: **how does the URL decide which screen, which layout, which navigation items and which breadcrumbs the person sees, and what happens when the URL is wrong, old, private or shared?**

It does not repeat three neighbouring topics. Read them where they apply:

- [01 UI Architecture Fundamentals](./01-UI-ARCHITECTURE-FUNDAMENTALS.md): composition, layouts as components, where routing sits in the component tree.
- [03 UI State Management](./03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md): URL state versus server state versus UI state. The search-param design rules live there; section 10 here only shows the router side.
- [04 Role-Based UI and Permissions](./04-ROLE-BASED-UI-AND-PERMISSIONS.md): the permission model, the 6-role matrix and the rule that frontend visibility is not authorization. Section 12 here only applies that rule to routes.

Glossary terms (RESEARCH_PLAN §4) are used as written: **mounted**, **rendered visible**, **hidden**, **unmounted**, **URL state**, **UI gating**, **AuthN**, **AuthZ**, **401**, **403**.

> **Key rule for this document.** A route guard (a component or loader that refuses to render a page) is **UI gating**. It decides what is drawn. It is never authorization. Every request a page makes must be refused by the API (SATURN: permission checks on each Fastify route, plus Postgres row-level security through `withOrg`). A person who edits the URL or calls the API directly skips every guard in this document.

## 1. Mental model

A URL is an input. The router maps it to a tree of **route matches**. Each match contributes a component (`Component` or `element`), optionally a `loader` (data before render), an `errorElement` (what to show if that match or its children throw), and metadata (`handle`). The rendered page is the nested composition of the matches, joined by `<Outlet />`.

```mermaid
flowchart TD
  URL["URL: /orders/123?stage=action"] --> M["Route matching<br/>(path patterns, rank)"]
  M --> R1["Route '/' (layout)<br/>element: ProtectedRoute + AppShell"]
  R1 --> R2["Child: ErrorBoundary scope<br/>(errorElement)"]
  R2 --> R3["Child 'orders/:orderId'<br/>lazy Component + loader"]
  R1 -. "errorElement" .-> E1["Shell error screen<br/>(sidebar lost)"]
  R2 -. "errorElement" .-> E2["Page error inside shell<br/>(sidebar kept)"]
  M -- "no match" --> NF["'*' route: Not Found page"]
  R1 -- "session null" --> LOGIN["Redirect /login?next=..."]
  R1 -- "no permission for path" --> DENY["In-page 'no access' (UI gating)"]
  R1 --> NAV["Nav model: items filtered<br/>by permission, org, flags"]
  R1 --> CRUMB["Breadcrumbs: from matches or menu"]
  R1 --> SCROLL["Scroll restoration per history entry"]
```

Three layers decide what the person sees, and they must not be confused:

| Layer | Decides | Who enforces |
|---|---|---|
| Routing | Which page component and layout match the URL | The router (UI) |
| UI gating | Whether a page, menu item or button is drawn | The client (not security) |
| Authorization | Whether the data or action is allowed | The API and the database |

## 2. Client versus server routing

| Question | Client routing (SATURN, `createBrowserRouter`) | Server routing (Next.js App Router, Remix/RR framework with SSR, classic server pages) |
|---|---|---|
| Where is the route table? | In the bundle (`apps/web/src/app/router.tsx`) | On the server, plus a client copy when using a framework |
| Who renders the first screen? | Browser, after `index.html` and JS load | Server (HTML arrives ready) or browser, depending on mode |
| Navigation | `history.pushState`/`replaceState` without reload, handled by the router | Client-side `<Link>` in the same way; full request on hard load |
| Hard load of `/orders/123` | Server returns the same `index.html` for every path (Vite SPA fallback); the router resolves the path | Server resolves the path and renders that page |
| Unknown path | Client `*` route | Server 404 response (status code visible to crawlers) |
| Auth check before first paint | Client: `ProtectedRoute` waits for `GET /v1/auth/me` | Server: can read cookies and redirect with HTTP 302 |
| Good for | Internal consoles behind login, fast navigation, no SEO need | Public marketing and content sites, SEO, server-side data |

SATURN is a signed-in console. It has no public SEO pages except `/track` (`apps/web/src/app/router.tsx:224-227`). A client router is the right fit. The cost: the server never knows the route, so a 404 for a bad path is a page, not a status code, and every guard runs in the browser after the JavaScript loads. That is acceptable only because the API enforces access independently.

## 3. Route types

### 3.1 Vocabulary

| Type | What it is | Example in SATURN |
|---|---|---|
| Nested route | A route whose `children` render inside its parent's `<Outlet />` | `/` has children such as `orders` (`router.tsx:237`) |
| Layout route | A route with no path of its own, or a path that wraps children with shared chrome | The `errorElement` scope inside `/` (`router.tsx:241-242`); `AppShell` itself |
| Index route | The child rendered at the parent's exact path | `{ index: true, lazy: DashboardPage }` (`router.tsx:244`) |
| Protected route | A layout that checks the session before rendering children | `ProtectedRoute` wraps `AppShell` (`router.tsx:230-233`) |
| Public route | A route with no guard | `/login` (`router.tsx:220`), `/track` (`router.tsx:225`) |
| Dynamic route | A segment with a parameter | `orders/:orderId`, `products/:productId`, `customers/:customerId`, `platform/:storeId` (`router.tsx:264, 267, 286, 279`) |
| Splat / catch-all | `*` matches anything not matched above | `{ path: "*", lazy: NotFoundPage }` (`router.tsx:295`) |
| Lazy route | The route's module loads only when the route matches | Every SATURN page uses `lazy` (`router.tsx:19-216`) |

### 3.2 Matching rules (React Router, verified against the library's docs in general terms)

- Static segments outrank dynamic ones (general React Router matching rule, not in the fetched pages), so `orders/new` and `orders/board` win over `orders/:orderId`. SATURN relies on this (`router.tsx:261-263`). The order of entries in the array does not matter for this rule.
- A route with `children` and no `path` is a layout.
- The `*` route matches last and should sit inside the shell so the sidebar stays (`router.tsx:295`).

### 3.3 Lazy routes

SATURN uses the route-level `lazy` property, not `React.lazy` with `element`. The comment in `router.tsx:9-15` gives the reason: the chunk loads inside a navigation transition, so the page does not suspend during synchronous input. The shape is:

```ts
// Checked: scratchpad doc05, e-data-router.tsx (type-checks, strict options)
{
  path: "orders/:orderId",
  lazy: {
    Component: async () => (await import("./f-login-page")).OrderDetailStub,
  },
  loader: async ({ params }) => { /* prime cache */ return null; },
}
```

The object form (each property loads on its own) appears in the scratchpad snippet with the comment "React Router 7.5+". The installed version is `react-router@7.18.5` (checked in `node_modules/.pnpm`). The fetched documentation page showed the function form that returns `{ Component, loader }`. The fetched page did not describe the object form, so treat the version note as **unverified**; see section 20.3.

Rules that matter for SATURN:

- Each `import()` must be a literal string so Vite can split the chunk. SATURN's `lazyImports` object does this (`router.tsx:19-216`).
- A route module that fails to load throws into the route's `errorElement` (section 7), not into the global boundary.
- A slow chunk shows nothing unless a pending indicator exists. SATURN has none (`router.tsx` has no `useNavigation` use; section 5.3).

## 4. Route tree in SATURN (the shell layout)

SATURN has one protected layout at `/` and a flat list of children. The structure, from `apps/web/src/app/router.tsx:218-299`:

```text
/login            (public, lazy LoginPage, errorElement)
/track            (public, lazy TrackPage, errorElement)
/                 element: ProtectedRoute > AppShell, errorElement: RouteErrorScreen (shell)
  (scope)         errorElement: RouteErrorScreen (page errors stay in shell)
    index         DashboardPage
    orders, orders/board, orders/new, orders/:orderId, ...
    products, products/import, products/:productId
    inventory/availability, /movements, /adjustments, /transfers, /reservations, /locations
    customers, customers/insights, customers/new, customers/:customerId
    platform, platform/:storeId
    ... 30 more static paths
    *             NotFoundPage (lazy)
```

Observations (from reading the file; no browser run):

- Two `errorElement` scopes: one for the shell (`router.tsx:237`) and one for the page list (`router.tsx:241-242`). The comment at lines 235-240 explains the split. This is the right pattern.
- There are no nested layouts below the shell. Pages that need a second layer (for example, detail pages with tabs) draw their own tabs. That is acceptable for 60+ screens.
- Route and label data are duplicated: the path list in `router.tsx` and the nav list in `layout/nav-model.ts` must agree. Nothing checks this. Section 13 and 17 cover the fix.

## 5. React Router 7 data APIs

SATURN uses `createBrowserRouter` from `react-router-dom@7` (`apps/web/package.json`, `apps/web/src/app/router.tsx:1`). The `react-router-dom` package is a re-export of `react-router` in v7; both were installed at `7.18.5` in `node_modules/.pnpm`.

### 5.1 Concept table

| API | Purpose | SATURN use today | Notes |
|---|---|---|---|
| `createBrowserRouter` | Data router with the full feature set | `router.tsx:218` | Required for `loader`, `action`, `useBlocker` |
| `lazy` (route property) | Load a route's module on match | Every page | Fetched docs: "Most properties can be lazily imported" |
| `loader` | Load data before render; receives `params`, `request` | None | Would run in parallel with `lazy` |
| `action` | Mutation on form submit, then revalidation | None | SATURN mutates via TanStack Query and `lib/api/*` |
| `errorElement` | Render this when the match or a child throws | `router.tsx:221, 227, 236, 242` | Also catches 404 route errors |
| `useNavigation` | Pending state of the current navigation | None | Returns `state` (idle, loading, submitting) and `location` |
| `redirect` | Return or throw a redirect from a loader or action | None | Use for session checks that run before render |
| `useBlocker` | Intercept in-app navigation | None | Needs a data router; fetched docs say it does not cover hard reloads |
| `ScrollRestoration` | Restore scroll per history entry | None | Renders once, in a layout route |
| `useMatches` + `handle` | Read every match on the current page | None | Basis for route-driven breadcrumbs |
| `useSearchParams` | Read and write the query string | 6 pages (section 10) | Replace vs push is a choice per call |

### 5.2 `loader` and `redirect` (what they buy)

A loader runs before the page renders. A session check in a loader lets the router redirect before any page code draws. SATURN checks the session in a component (`ProtectedRoute`, `layout/ProtectedRoute.tsx:19-55`), so the shell can briefly show its boot splash, then the redirect. Both designs are valid; the loader design has one fewer frame of splash and makes the redirect a real HTTP-like navigation.

The snippet checked in scratchpad (`e-data-router.tsx`) shows the loader variant:

```ts
// Checked: scratchpad doc05, e-data-router.tsx (strict options, no errors)
async function shellLoader({ request }: LoaderFunctionArgs): Promise<Session> {
  const session = await queryClient.ensureQueryData(sessionQuery);
  if (session === null) {
    throw redirect(loginPathFor(new URL(request.url)));
  }
  return session;
}
```

Important: `ensureQueryData` returns cached data when fresh. The session query in SATURN is `["session"]` (`lib/auth/store.ts`). A network error must not become a redirect. The snippet throws only for `null` (no token or 401), which matches `ProtectedRoute` lines 40-54.

### 5.3 `useNavigation` (pending feedback)

`useNavigation()` returns `state` of `"idle" | "loading" | "submitting"` and the target `location`. A thin progress bar driven by it tells the person that a slow chunk is loading. Snippet `l-route-progress.tsx` (checked) does exactly that, returning `null` when idle. SATURN has no such bar. On a slow phone, a click on a sidebar item shows nothing until the chunk arrives. This is a **Phase B** item (section 19).

### 5.4 `useBlocker` (unsaved changes inside the app)

The fetched docs say `useBlocker` blocks in-app navigation and gives the caller a `blocker` with states `unblocked`, `blocked` and `proceeding`, plus `proceed()` and `reset()`. It needs a data router. The docs do not cover hard reloads or cross-origin navigation, so pair it with a `beforeunload` listener. Snippet `k-unsaved.tsx` (checked) shows both. Forms are covered in [07](./07-FORMS-AND-INTERACTION-STATES.md); SATURN has no blocker today, so an operator who edits an order draft and clicks a sidebar link loses the draft.

### 5.5 Actions

SATURN performs writes from event handlers through `lib/api/*` and TanStack Query mutations, not through route `action` functions. That is a valid choice given that TanStack Query already owns server state (see [03](./03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md)). Route actions would matter only for plain HTML forms that post without JavaScript, which the console does not need.

## 6. Redirects

### 6.1 Kinds of redirect in SATURN

| Trigger | Where | Target | Replaces history? | Keeps the page the person wanted? |
|---|---|---|---|---|
| No session on a protected route | `layout/ProtectedRoute.tsx:53-54` | `/login` | Yes (`replace`) | **No** |
| 401 from any API call | `lib/auth/store.ts:63-66` (`window.location.assign("/login")`) | `/login` | Full reload, new entry | **No** |
| Signed in, opens `/login` | `pages/auth/LoginPage.tsx:172` | `/` | Yes | Not applicable |
| Login succeeds | `pages/auth/LoginPage.tsx:182` (`navigate("/", { replace: true })`) | `/` | Yes | **No** |
| Platform admin opens another page | `layout/AppShell.tsx:149-151` | `/platform` | Yes | Not applicable |
| Unknown path | `router.tsx:295` | Not Found page | No | Not applicable |

The two rows marked **No** are the gap. The person who opens `/orders/123?stage=action` while signed out is sent to `/login`, signs in, and lands on the dashboard. They must navigate again. The 401 path is worse: the page reloads with `window.location.assign`, so any draft in memory is lost and the destination is gone.

### 6.2 Returning the person to their page after login

The fix is to carry the destination in the URL (`?next=`), not in `location.state`. Reasons:

- `location.state` lives in `history.state`. It survives in-app navigation and back/forward, but **not** a full page reload. SATURN's 401 handler does a full reload (`lib/auth/store.ts:63-66`), so state would be lost in exactly the case that needs it.
- A query parameter is visible, bookmarkable and survives a copy-paste into a new tab.
- It is user input, so it must be validated. An open redirect (`?next=https://evil.example`) is the classic bug.

The checked helper (`a-return-to.ts`, run with `rt-test.mts`):

```ts
// Checked: scratchpad doc05, a-return-to.ts. Accept only same-app paths.
export function safeReturnTo(raw: string | null): string {
  if (raw === null || raw === "") return "/";
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return "/";
  let url: URL;
  try { url = new URL(raw, "https://saturn.invalid"); } catch { return "/"; }
  if (url.origin !== "https://saturn.invalid") return "/";
  if (url.pathname === "/login") return "/";           // no redirect loop
  return `${url.pathname}${url.search}${url.hash}`;
}
```

Results of running the scratchpad test (node, the file as written): `"/orders?stage=action"` is kept; `"//evil.com"`, `"/\\evil.com"`, `"https://evil.com"`, `"javascript:alert(1)"` and `"/login?next=/x"` all become `/`. One result to note: the tab-character input `"/\tevil"` becomes `/evil`, because `URL` strips tabs. That stays on the same origin, so it is harmless, but a test should lock it.

The writer side (`loginPathFor`) puts the full path, search and hash into `next` and encodes it. The reader side (`useAfterLogin`, file `c-login-redirect.tsx`) calls `navigate(target, { replace: true })` on success. The 401 handler uses the same writer (`d-unauthorized.ts`), so a 401 also carries the destination. Everything above was type-checked with SATURN's strict options; the runtime results come from the node run.

Caveats:

- `next` survives the reload only if the 401 handler is changed to build the URL from `window.location`. Today it does not (`lib/auth/store.ts:63-66`).
- A login form must read `next` **after** the password succeeds, not before, so a failed attempt keeps it.
- Logging in as a different organization or with fewer permissions can make `next` point at a page the person cannot see. The in-page "no access" state handles that (section 12), so the redirect stays safe.

### 6.3 Redirects for moved pages

When a page moves (for example `/reports/morning` stays but `/customers/insights` once lived elsewhere), keep an old path as a `redirect`-returning route, so bookmarks and n8n links still work. SATURN has no such redirect routes today. Add them as a `loader: () => redirect("/new")` on a small route, not as a component that navigates in an effect (an effect-based redirect flashes the old page and breaks Back).

## 7. Not Found and error routes

SATURN has three error surfaces. Each has a job:

| Surface | Triggered by | Renders | Code |
|---|---|---|---|
| Shell `errorElement` | A crash in `ProtectedRoute`/`AppShell` or a root loader | Full-screen error (`RouteErrorScreen`) | `router.tsx:221, 227, 236`; `components/ErrorScreen.tsx:90-96` |
| Page `errorElement` (scope) | A lazy chunk fails to load, or a page throws while drawing | Error inside the shell; sidebar keeps working | `router.tsx:241-242` |
| Not Found (`*`) | A path that matches no route | `NotFoundPage` inside the shell | `router.tsx:295`; `pages/system/NotFoundPage.tsx:10-68` |
| In-page "no access" | Path permission missing (UI gating) | `EmptyState` with access text | `layout/AppShell.tsx:156-160` |
| Boundary outside router | Crash in the floating sync button | Silent | `layout/AppShell.tsx:87-89` |

Details to get right:

- `RouteErrorScreen` reads `useRouteError()` and maps a 404 route error to the "Not found" text (`components/ErrorScreen.tsx:90-96`). A route error with status 404 is different from the `*` page: the former is thrown by a loader (`throw new Response(null, { status: 404 })`), the latter is a matched route. Use the `*` page for unknown URLs and a thrown 404 for a missing record. For example, `/orders/999999` should throw a 404 from its loader when the order does not exist, and show a "not found for this order" message inside the shell, not the generic page. SATURN's detail page does this in the component instead (not verified; see section 20.3).
- `NotFoundPage` renders its own `<main>` (`NotFoundPage.tsx:14`) inside `AppShell`'s `<main>` (`AppShell.tsx:77`). That nests two `main` landmarks. Verify in a browser before changing; the fix is a `<div>` with a heading.
- The 404 page links to `/` (`NotFoundPage.tsx:60-65`). Good: the person has one clear way back.
- Error recovery: `ErrorBoundary` resets on `resetKey={location.pathname}` (`AppShell.tsx:87`), so navigating away clears a crash. The route error screen has no retry, so a transient chunk failure needs a full reload. A retry button that calls `router.revalidate()` or re-imports the chunk is a Phase B item.

## 8. Deep links

A deep link is a URL that opens the right screen with the right state from cold. Rules:

1. **Everything the screen needs is in the URL.** Entity id in the path (`/orders/:orderId`); filters, sort, page and tab in the query string (section 10); transient UI (open dialog, selected rows, draft text) is not in the URL and is lost on a shared link. That is correct: a deep link should not reopen a half-finished dialog.
2. **Cold load works.** The first render must not depend on navigation history. SATURN's `OrdersPage` reads its filters from `useSearchParams` on first render (`pages/orders/OrdersPage.tsx:42-51`), so `/orders?stage=action&range=7d` works from cold.
3. **Old links keep working.** `OrdersPage` still reads a legacy `?status=` (`OrdersPage.tsx:45-46`, comment at line 47: "An old link with only ?status= still works"). That is the model to copy.
4. **Auth happens first.** A deep link opened signed out must go to login and come back (section 6.2). This is the current gap.
5. **Permission happens second.** A deep link to a page the person cannot use shows "no access" in the page (section 12), with the same URL.
6. **The Shopify and order numbers are stable.** `/orders/:orderId` uses the SATURN id; the displayed order number is Shopify's (commit `6023610869`). A link shared by number needs a lookup route, which SATURN does not have.

## 9. Breadcrumbs

### 9.1 The pattern (W3C APG)

The fetched APG breadcrumb page says the trail is "a list of links to the parent pages of the current page in hierarchical order". It requires:

- A `nav` landmark with an accessible name (`aria-label` or `aria-labelledby`).
- A list of links, in order from the top level to the current page.
- `aria-current="page"` on the link to the current page. If the current item is not a link (plain text), `aria-current` is still the right marker; the fetched page says the current item does not have to be a link.

The APG page does not say the list must be `<ol>`, although `<ol>` is the common choice and the checked snippet uses it. Treat `<ol>` as a convention, not a requirement from the fetched text.

### 9.2 Two ways to build the trail

| Source of truth | How | Pro | Con |
|---|---|---|---|
| Menu labels (SATURN today) | Walk the path, look up each prefix in the nav model (`AppShell.tsx:99-135`) | Reuses the labels already translated | A page that is not in the menu gets no crumb; detail ids are dropped by hand |
| Route tree (`useMatches` + `handle`) | Each route declares `handle: { crumb }` (snippet `h-breadcrumbs.tsx`, checked) | The crumb is attached to the route that owns it; a crumb can read loader data (for example the order number) | Needs a data router; every route needs a `handle` |

SATURN's current approach works because its routes map one-to-one with menu items. It breaks for `/orders/new` and `/customers/new`: they inherit the parent's label by prefix or, if no nav entry matches, show no crumb. Section 13 explains the fix.

### 9.3 SATURN's current behaviour

- `crumbsFromPath` builds crumbs from the nav model and hides the trail when there is one crumb or fewer (`AppShell.tsx:79-81`).
- The last crumb has no link (`AppShell.tsx:117-122`). Good.
- The trail is rendered by `components/ui/Breadcrumbs.tsx`: a `nav` with `aria-label` from `nav.breadcrumb` (`Breadcrumbs.tsx:19-20`), with `aria-current="page"` on the last item (`Breadcrumbs.tsx:37`). Good, matches APG.
- Detail routes keep the collection crumb and drop the id, by skipping `:param` segments (`AppShell.tsx:106-108`). A detail page whose record name is more useful than its id (for example the product title) cannot put that name in the trail today.

### 9.4 Checked snippet

```tsx
// Checked: scratchpad doc05, h-breadcrumbs.tsx (strict options)
export function RouteBreadcrumbs({ label, t }: { label: string; t: (key: string) => string }) {
  const crumbs = useMatches().flatMap((match) => {
    const handle: unknown = match.handle;
    if (!hasCrumb(handle)) return [];
    const text = typeof handle.crumb === "function" ? handle.crumb(match) : t(handle.crumb);
    return [{ id: match.id, to: match.pathname, text }];
  });
  if (crumbs.length < 2) return null;
  return (
    <nav aria-label={label}>
      <ol>
        {crumbs.map((c, i) => (
          <li key={c.id}>
            {i === crumbs.length - 1
              ? <span aria-current="page">{c.text}</span>
              : <Link to={c.to}>{c.text}</Link>}
          </li>
        ))}
      </ol>
    </nav>
  );
}
```

`handle` is `unknown` in data mode, so the snippet narrows it with a type guard. A `crumb` may be a function of the match, which lets a route show loader data in its label.

### 9.5 Mistakes to avoid

- Do not put the current page inside a link with `aria-current` on the `<a>` alone. Put it on the element that is the current item.
- Do not render a crumb for the dashboard `/` and then one for the only item. The rule "hide at one or fewer" in SATURN is right.
- Do not translate crumbs with the current language cached in a variable outside the component; read `t` in render so the Arabic switch works.
- In RTL the separator must flip. SATURN's separator is an SVG with `aria-hidden` (`Breadcrumbs.tsx:54`); check the direction with a real Arabic page before trusting it.

## 10. Typed search params

Search params are URL state. The design rules (what belongs in the URL, validation, defaults that stay out of the URL) are owned by [03](./03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md). This section covers what the router gives you and what SATURN does.

### 10.1 What SATURN does

`OrdersPage` reads each key by hand:

- `stage`, `status`, `q`, `channel`, `range` (`pages/orders/OrdersPage.tsx:44-51`).
- `isStageId` and `isOrderRange` validate the two keys that have a finite set (`OrdersPage.tsx:47` and `:51`). Other keys are trusted strings.
- `setParam` copies the search params, sets or deletes one key, and calls `setSearchParams(next, { replace: true })` (`OrdersPage.tsx:55-63`). `replace: true` keeps typing in the search box out of Back history. That is the right choice for filters.
- The stage chip clears `status` and `page` in the same handler (`OrdersPage.tsx:173-178`). That is correct: a stage change must reset the status filter.
- Five other pages read search params too: `CustomerDetailPage`, `QuotesPage`, `AuditLogPage`, `MovementsPage`, `TrackPage`. Each does its own parsing.
- `OrdersFilters.tsx` documents that URL-param state is owned by the page (its comment near line 21), not the filter component. That split is good: the filter component is controlled and easy to test.

### 10.2 The gap

Parsing is repeated in six places. Nothing guarantees a `range` default is never written into the URL, nothing validates `page` as an integer, and a typo in a key name is silent. Calling `setSearchParams` twice in one handler loses the first change, because the second call reads the old `searchParams`. React Router's docs say a functional update does not queue like `setState`; the scratchpad notes this too (`g-search-params.ts`).

### 10.3 A typed helper (checked)

`g-search-params.ts` (checked with strict options) defines parsers with `parse(raw)` and `serialize(value)`. The core is:

```ts
// Checked: scratchpad doc05, g-search-params.ts (strict options, no errors)
export const param = {
  oneOf<const V extends readonly string[]>(values: V, fallback: V[number]): Parser<V[number]> {
    return {
      parse: (raw) => (raw !== null && (values as readonly string[]).includes(raw) ? (raw as V[number]) : fallback),
      serialize: (v) => (v === fallback ? null : v), // defaults stay out of the URL
    };
  },
  // text(fallback) and int(fallback, min, max) follow the same shape
};
```

The hook reads every key through its parser and writes a patch in one `setSearchParams` call, so two keys change atomically. The orders schema (`ordersSearch`) and the audit schema (`auditSearch`) appear in the same file. Scratchpad files are not part of SATURN: adopting this is a Phase B change (section 19).

### 10.4 Rules

- Parse on read; never trust `searchParams.get` to be a valid value (the URL is user input).
- Serialize defaults to "absent", so the URL stays short and a shared link means the same thing.
- Write with `replace: true` for filters and sorts; use push only for a real navigation (opening a detail page, switching tabs that people expect in Back history).
- Keep one write per user action.

## 11. `location.state`

`location.state` is data attached to a history entry: `navigate("/orders/1", { state: { from: "/orders?stage=action" } })`. It is the right tool for **transient** information between two screens in one session (for example, "came from the list with these filters"). It is the wrong tool for anything that must survive reload or be shared.

| Use `location.state` for | Use the URL for |
|---|---|
| "Back" target when the list is filtered | Filters, sort, page, tab |
| A toast to show once after save | The record id |
| Scroll memory of the origin page (usually not needed; see section 12) | Anything a link should reproduce |

SATURN does not use `location.state` (a search for `location.state` and `state: {` in `apps/web/src` returned nothing). The detail page's back link goes to `/orders` without the filters. The checked snippet `m-back-link.tsx` reads `state` as `unknown` and validates it (`readFrom`, starts with `/`, not `//`), because the state may be missing (new tab, deep link) or stale (an older build). That is the required pattern. A simpler and more robust alternative is to pass `from` in the URL of the detail link, which also survives reload.

## 12. Scroll restoration

Data routers can render `<ScrollRestoration />` once, in a layout route (checked snippet `o-scroll.tsx`). The library default keys the saved position by `location.key`: Back returns to the saved position of that entry, and a new navigation starts at the top. The snippet comment says keying by pathname would reopen every visit to `/orders` at an old position. This is from the snippet's comment and from memory, not from the fetched docs; see section 20.3.

SATURN has no `ScrollRestoration`. Its shell (`AppShell.tsx:73-85`) renders the page inside a `<main>` with the browser's default behaviour. In practice this means: after a long list, opening an order and pressing Back returns to the top of the list. Also, the `<main>` scroll container is the page, not an inner element, so `ScrollRestoration` works without changes to the layout.

Also: the phone menu closes on every path change (`AppShell.tsx:33-35`). Good, and unrelated to scroll.

Focus after navigation: `n-route-focus.tsx` (checked) moves focus to the page `<h1>` after a client-side navigation and sets `document.title`. SATURN sets no title per page; the browser tab always shows the same title. See section 16.

## 13. Dynamic navigation

The sidebar, the command palette and the breadcrumbs all need "what may this person see here". Five inputs can feed that:

| Input | Where it comes from in SATURN | Example |
|---|---|---|
| User | `session.user` (`lib/auth/store.ts`) | Platform admin sees only `/platform` (`AppShell.tsx:149-151`) |
| Permission | `session.user.permissions` string list | `orders:read` on the Orders item (`nav-model.ts`) |
| Organization | Session carries the active organization (one organization per user in practice) | Platform store lists (`navSectionsFor`, `nav-model.ts`) |
| Route | The current path (`pathname`) | Active item and folded section (`Sidebar.tsx:172`) |
| Feature flags | None. No flag system exists; a search for flags in `apps/web/src` returned nothing | Not applicable |

### 13.1 How SATURN filters

- `NAV_SECTIONS` is a static array with a `permission` on most items (`nav-model.ts:51` onwards).
- `visibleNavSections(sections, permissions)` keeps items with no permission or with a held one, and drops empty sections (`nav-model.ts:221`).
- `navSectionsFor(platformAdmin)` returns the platform list for super admins (`nav-model.ts:216`).
- `requiredPermissionFor(path)` returns the permission of the **longest** nav `to` that prefixes the path (`nav-model.ts:391-402`). This is how the in-page gate knows what a path needs. The root `/` is skipped (`nav-model.ts:397`).
- The sidebar uses the same function and renders the active item and its section open (`Sidebar.tsx:137-140`, `:172`).
- v1.7 keeps folded lists mounted, hidden, so `aria-controls` always points at an element (`Sidebar.tsx:196-197`). A folded section is `hidden`, so it is not rendered visible, but it stays mounted (glossary term).
- The command palette lists the same visible pages (`CommandPalette.tsx:62`) and offers "new order" only with `orders:write` (`CommandPalette.tsx:71`) and "search orders" only with `orders:read` (`:80`).

### 13.2 The problem with one list for several jobs

The nav list is used as the route guard (`requiredPermissionFor`), the menu, the palette and the crumbs. That is convenient and it causes three bugs:

1. A page that is not in the menu has no permission entry unless it matches a prefix. `/orders/new` inherits `orders:read` from `/orders` and `/customers/new` from `/customers`. Anyone with read access can open the create form and see the page; the API still decides on save. A writer's page should require `orders:write` in the route metadata.
2. A flag or org rule cannot be attached to a route without editing the menu list.
3. A path not in the menu is treated as "no permission needed" (`requiredPermissionFor` returns `undefined`, and `Guarded` lets it through, `AppShell.tsx:156-158`). That is fail-open for UI, and the API is the only real protection.

### 13.3 Target shape (route registry)

The checked file `i-route-registry.ts` describes one table that every surface reads. Its test (`i-test.mts`) ran in node with output:

```text
/orders          /orders          canOpen=true   active=/orders
/orders/new      /orders/new      canOpen=false  active=/orders     (needs orders:write)
/orders/123      /orders/:orderId canOpen=true   active=/orders
/orders/board    /orders/board    canOpen=true   active=/orders
/customers/new   /customers/new   canOpen=false  active=/customers
/nope            undefined        canOpen=true   active=undefined
```

The `/nope` row is a warning about the snippet itself: `canOpen(undefined)` returns true, so an unknown path is open for UI purposes, which matches SATURN today. A production registry should return "not found" for `undefined` and let the `*` route handle it. The snippet passes type-check; its behaviour for unknown paths is the thing to fix before reuse.

### 13.4 Rules for dynamic navigation

- Compute the list from one function of `(user, permissions, org, flags)`. Do not hide items with CSS (glossary: hidden is not unmounted; for a menu it is acceptable, but the item must not be reachable by keyboard).
- The list is UI. A hidden item can still be reached by typing the URL; the API must refuse it.
- Count and badge numbers in the menu (for example, stale orders) are server data. Put them in TanStack Query, not in the registry.

## 14. Authorization is not routing

Be explicit about where each rule lives:

| Rule | UI (routing/gating) | API / database |
|---|---|---|
| "Only signed-in people see the console" | `ProtectedRoute` (`layout/ProtectedRoute.tsx:53-54`) | Every `/v1/*` route rejects a missing token with 401 |
| "Only people with `orders:read` see orders" | `Guarded` and nav filter (`AppShell.tsx:156-160`) | route permission check for `orders:read`; RLS through `app_perm_orgs('orders:read')` |
| "Only a super admin manages Shopify links" | `Guarded` platform path (`AppShell.tsx:146-155`) | `/v1/platform/*` checks platform admin |
| "Only the owner of an org sees its finance" | Menu filter | Route check and RLS |

A reviewer should be able to delete every UI rule and still have the same security. If removing `Guarded` would expose data, the rule is in the wrong place. Today, removing `Guarded` would expose only screens: the API refuses the data (the comment at `AppShell.tsx:137-141` says this, correctly).

Detail on roles, the permission matrix and the permission string model is in [04](./04-ROLE-BASED-UI-AND-PERMISSIONS.md).

## 15. Next.js App Router comparison (brief, unverified)

No Next.js page was fetched for this document. Everything in this section is from general knowledge and is **unverified** against Next.js's current documentation. Check before quoting.

| Topic | React Router 7 data router (SATURN) | Next.js App Router (general knowledge) |
|---|---|---|
| Route definition | Object array (`createBrowserRouter`) | File system (`app/orders/[orderId]/page.tsx`) |
| Layouts | Parent route with `<Outlet />` | `layout.tsx` per folder, persists across navigation |
| Loading state | `lazy`, `useNavigation`, `HydrateFallback` | `loading.tsx` per segment (Suspense) |
| Errors | `errorElement` per route | `error.tsx` per segment, `not-found.tsx` |
| Redirect | `redirect()` in loader/action | `redirect()` / `notFound()` from server code |
| Auth guard | Component or loader in the layout | Middleware, server layout checks |
| Data | `loader` (client or framework SSR); TanStack Query | Server Components fetch on the server |
| Search params | `useSearchParams` (client) | `searchParams` prop on pages, and `useSearchParams` in client components |
| Scroll | `ScrollRestoration` | Built in, with options |

For SATURN the difference that matters is the server rendering model. A signed-in console gains little from server components, and the existing API already owns the data. Moving to Next.js would be a rewrite, not a routing change, and is outside Phase B.

## 16. Comparison tables

### 16.1 Where each concern lives

| Concern | Recommended place | SATURN today |
|---|---|---|
| Route table | One object array, lazy chunks | `router.tsx` (yes) |
| Session check | Layout loader or layout component | `ProtectedRoute` component |
| Page permission | Route metadata (`handle.permission`) | Nav `permission` by prefix (`nav-model.ts`) |
| Menu | Derived from the registry | Static list (`nav-model.ts`) |
| Breadcrumbs | `useMatches` + `handle.crumb` | Derived from menu labels (`AppShell.tsx:99-135`) |
| Search params | Typed parser hook | Hand-parsed in 6 pages |
| Destination after login | `?next=` validated | Dropped (`LoginPage.tsx:182`) |
| Unsaved changes | `useBlocker` + `beforeunload` | None |
| Pending feedback | `useNavigation` bar | None |
| Scroll | `ScrollRestoration` in shell | Browser default |
| Document title | Per route (`handle.title`) or effect | Fixed |
| Not Found | `*` in shell | Yes (`router.tsx:295`) |

### 16.2 Redirect options

| Option | Works in | Keeps Back history clean | Use for |
|---|---|---|---|
| `<Navigate replace />` in render | Any router | Yes | Session gate in a component (SATURN) |
| `redirect()` in loader | Data router | Yes | Session gate before render |
| `navigate()` in `useEffect` | Any | Often no (pushes, flashes page) | Avoid |
| `window.location.assign` | Any | No, full reload | Only when the app state must be thrown away (401) |

### 16.3 Where to keep the return path

| Place | Survives reload | Shareable | Validated by default | Verdict |
|---|---|---|---|---|
| `?next=` query | Yes | Yes | No (must validate) | Use |
| `location.state` | No (full reload) | No | No | Do not use for login |
| `sessionStorage` | Yes (same tab) | No | No | Works, but hidden from the URL; avoid unless needed |
| Nothing (today) | n/a | n/a | n/a | Loses destination |

## 17. In SATURN (file:line citations)

| Concern | Evidence | Assessment |
|---|---|---|
| Router and lazy routes | `apps/web/src/app/router.tsx:19-216` (lazy map), `:218` (`createBrowserRouter`) | Good: literal `import()` paths for splitting; the comment at `:9-15` explains why |
| Public routes | `router.tsx:219-227` (`/login`, `/track`) | Good |
| Shell and page error scopes | `router.tsx:230-242`; `components/ErrorScreen.tsx:90-96` | Good split |
| Index and detail routes | `router.tsx:244`, `:263-264`, `:267`, `:286` | Static before dynamic: correct |
| Not Found | `router.tsx:295`; `pages/system/NotFoundPage.tsx:10-68` | Works; nested `<main>` to verify (`NotFoundPage.tsx:14`) |
| Protected shell | `layout/ProtectedRoute.tsx:19-58` | Shows splash, unreachable state, redirect without `next` (`:53-54`) |
| Shell layout and crumbs | `layout/AppShell.tsx:55`, `:79-82`, `:99-135` | Crumbs from menu, last crumb unlinked |
| Remount per page | `layout/AppShell.tsx:82` (`key={location.pathname}`) | Remounts the page on path change, which resets local state. Correct for a different page; wrong if two URLs should share one page's state (such as tabs that are paths) |
| Route-level error reset | `layout/AppShell.tsx:87` (`resetKey={location.pathname}`) | Good |
| Mobile menu closes on navigation | `layout/AppShell.tsx:33-35` | Good |
| Gating component | `layout/AppShell.tsx:142-162` (`Guarded`) | UI gating only; comment at `:137-141` says so |
| Path-to-permission | `layout/nav-model.ts:391-402` | Longest prefix; unknown paths open for UI |
| Nav filter | `layout/nav-model.ts` (`visibleNavSections`, `navSectionsFor`) | Good, one function |
| Sidebar | `layout/Sidebar.tsx:137-140`, `:172` (`holdsCurrent`), `:196-197` (folded list kept mounted), `:200-216` (`NavLink`, `aria-current` at `:204`) | Correct: menu open for current section; folded list stays mounted |
| Command palette | `layout/CommandPalette.tsx:32` (Ctrl/Cmd+K), `:62` (pages), `:71`, `:80-87` (search to `/orders?q=`) | Good; search redirects via URL |
| Login destination | `pages/auth/LoginPage.tsx:172` (signed-in redirect to `/`), `:182` (navigate to `/`) | Destination dropped |
| 401 handling | `lib/auth/store.ts:63-66` (`window.location.assign("/login")`) | Full reload; destination lost |
| Orders search params | `pages/orders/OrdersPage.tsx:42-63`, `:173-178`; `OrdersFilters.tsx` (comment near `:21`) | Good model; hand-parsed |
| Other search param pages | `CustomerDetailPage.tsx:46`, `QuotesPage.tsx:43`, `AuditLogPage.tsx:250`, `MovementsPage.tsx:96`, `TrackPage.tsx:45` | Repeated parsing |
| Breadcrumb component | `components/ui/Breadcrumbs.tsx:19-20` (`nav` labelled), `:37` (`aria-current`), `:54` (separator `aria-hidden`) | Matches APG |
| Not used | `loader:`, `action:`, `useBlocker`, `useNavigation`, `ScrollRestoration`, `location.state`, `redirect(`, feature flags: no matches in `apps/web/src` (grep, this session) | Gap list for Phase B |

Version note: `SATURN_VERSION = "v1.7"` (`apps/web/src/layout/SaturnVersion.tsx`). This document does not change the version.

## 18. Pitfalls

1. **Guard as security.** A route guard that hides a page is not protection. Every guarded page must also be guarded in the API (section 14).
2. **Two sources of truth for routes.** The path list in `router.tsx` and the nav list in `nav-model.ts` drift. Add one registry (section 13.3) and a test that every route has a label or is marked hidden.
3. **Permission by prefix.** `/orders/new` inheriting `orders:read` from `/orders` opens a create form to read-only users (section 13.2).
4. **Fail-open unknown paths.** `requiredPermissionFor` returns `undefined` for paths it does not know, so `Guarded` lets them through (section 13.2 point 3).
5. **Dropping the destination.** Login and 401 lose the page (section 6.1).
6. **Redirects in effects.** A `useEffect` redirect flashes the old page and pollutes history. Use `<Navigate replace />` or a loader `redirect`.
7. **`location.state` for shared data.** It vanishes on reload and cannot be shared (section 11).
8. **Setting search params twice in one handler.** The second call overwrites the first (section 10.2). Build one `URLSearchParams` and write once.
9. **Push on every keystroke.** A search box that pushes history makes Back useless. Use `replace: true` and debounce (`OrdersPage.tsx` uses `useDebounced`, line 52).
10. **Remount by path hides state.** `key={location.pathname}` (`AppShell.tsx:82`) is intentional, but a page whose tabs are paths will lose its draft when the tab changes.
11. **Nested `main`.** A page-level `<main>` inside the shell's `<main>` gives two landmarks (section 7).
12. **Unknown path treated as open.** The sample registry returns `canOpen = true` for `undefined` (section 13.3). Do not copy that default.
13. **Lazy chunk failure with no retry.** A failed `import()` shows the error screen; without a retry the operator reloads the whole page.

## 19. Phase B recommendations (ranked)

Ranked by value for the operator, then by risk. Each needs the owner's approval before work starts (RESEARCH_PLAN §1, decision 1).

| Rank | Change | Why | Effort | Risk |
|---|---|---|---|---|
| 1 | Keep the destination through login and 401 with a validated `?next=` (`safeReturnTo`, `loginPathFor`), and make the 401 handler build it from `window.location` | Operators open links from WhatsApp and n8n; they should land where they meant to go | Small | Low: validated, tested |
| 2 | One route registry: path, label key, permission (`orders:write` for `/orders/new`), optional flag; read by guard, menu, palette and crumbs; test that every route is listed | Fixes the prefix-permission gap and drift between `router.tsx` and `nav-model.ts` | Medium | Medium: touches every nav surface; add tests first |
| 3 | Route-driven breadcrumbs (`useMatches` + `handle.crumb`), with a loader-sourced label for detail pages (order number, product name) | Detail pages show a real name instead of dropping the id | Medium | Low |
| 4 | A pending bar from `useNavigation` under the topbar | Slow phones show feedback on every click | Small | Low |
| 5 | Typed search-param hook (section 10.3) for the six pages | Removes repeated parsing; one atomic write per action | Medium | Low: per page |
| 6 | Unsaved-changes guard on order edit and new-order forms (`useBlocker` + `beforeunload`) | Stops silent draft loss; coordinate with [07](./07-FORMS-AND-INTERACTION-STATES.md) | Small per form | Medium: blocker must not trap a saved form (snippet handles it) |
| 7 | `ScrollRestoration` in the shell | Back returns to the same place in long lists | Small | Low; verify on the orders list first |
| 8 | Remove the nested `<main>` in `NotFoundPage` and add a per-page `document.title` | Correct landmarks; tabs show the page name | Small | Low |
| 9 | Retry on route error (`router.revalidate()` or re-import the chunk) | Transient chunk failures recover without a reload | Small | Low |
| 10 | Make `canOpen(undefined)` and unknown paths return "not found" in the registry; keep the `*` route | Removes fail-open for unknown paths | Small | Low |

Do not do in Phase B:

- Move to Next.js or server rendering (section 15): no gain for a signed-in console.
- Add route `loader`s for every page to replace TanStack Query: server state stays in the model described in [03](./03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md).
- Add a feature-flag route system before there is a flag provider. SATURN has none today (section 13).

## 20. Verification status and sources

### 20.1 Sources fetched (4 of 4 allowed)

| # | URL | Used for | Result |
|---|---|---|---|
| 1 | https://reactrouter.com/start/data/route-object | `lazy`, `loader`, `action`, route object properties | Fetched. `lazy` is described as "Most properties can be lazily imported"; loader and action described. Does not describe `errorElement`, `children`, `index` or `path` as properties, and does not say whether a lazy module can export `loader` or `errorElement`. |
| 2 | https://www.w3.org/WAI/ARIA/apg/patterns/breadcrumb/ | Breadcrumb requirements | Fetched. `nav` with label, list of links in hierarchical order, `aria-current="page"` on the current item. Does not require `<ol>` or a link on the current item. |
| 3 | https://developer.mozilla.org/en-US/docs/Web/API/History_API | `pushState`, `replaceState`, `popstate`, `scrollRestoration` | Fetched, but the summary did not cover them; the page refers to sub-pages. Points to `History.pushState()`, `History.replaceState()`, `popstate` and `History.scrollRestoration`. **Not verified** from the sub-pages (not fetched). |
| 4 | https://reactrouter.com/api/hooks/useBlocker | `useBlocker` behaviour | Fetched. Blocker states `unblocked`, `blocked`, `proceeding`; `proceed()` and `reset()`; needs Framework or Data mode; does not handle hard reloads or cross-origin navigation. |

No other fetches were made.

### 20.2 What was type-checked and run

All snippets are in `/private/tmp/claude-502/s/616130458840/scratchpad/doc05/`, not in `apps/web/src`.

- `tsconfig.json` in that folder uses SATURN's strict options (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax`, `isolatedModules`, Bundler resolution, `skipLibCheck`). The `node_modules` link points to `apps/web/node_modules`, which provides `react-router-dom` (v7) and `react`/`@types/react` 18.
- Result: `tsc -p tsconfig.json` exits 0 with no diagnostics. It covers 15 files, including `.ts` and `.tsx` snippets: `a-return-to.ts`, `b-require-session.tsx`, `c-login-redirect.tsx`, `d-unauthorized.ts`, `e-data-router.tsx`, `f-login-page.tsx`, `g-search-params.ts`, `h-breadcrumbs.tsx`, `i-route-registry.ts`, `j-sidebar-link.tsx`, `k-unsaved.tsx`, `l-route-progress.tsx`, `m-back-link.tsx`, `n-route-focus.tsx`, `o-scroll.tsx`.
- `.mts` files (`i-test.mts`, `rt-test.mts`) are not in that include list. They were type-checked with a second `tsconfig.mts.json` using the same strict flags: exits 0.
- Run with node 24: `rt-test.mts` (return-path cases, section 6.2) and `i-test.mts` (registry, section 13.3). Outputs are quoted above.
- Not run: any SATURN test, the Vite build, or a browser. No live database or store was touched.

### 20.3 Unverified claims (list)

1. The object form of `lazy` (each property separately) and the "React Router 7.5+" version note: the fetched page showed only the function form. Confirm against the 7.x changelog before quoting the version.
2. That `loader` and `lazy` run in parallel: the fetched page says "load component and loader in parallel before rendering" in a code comment only.
3. Default scroll-restoration key is `location.key`: from snippet comment and memory, not from the fetched pages.
4. `pushState` and `replaceState` do not fire `popstate`: from memory; the fetched MDN page did not state it.
5. `history.state` survives in-app navigation and not reload: from memory of browser behaviour.
6. Next.js App Router details (section 15): from memory.
7. The nested `<main>` in `NotFoundPage` causes two landmarks in the browser: from reading code; not checked in a browser or accessibility tree.
8. That a 404 thrown from a loader is shown by `RouteErrorScreen` as "Not found": from reading `components/ErrorScreen.tsx:90-96`; the loader path is not used in SATURN.
9. The `useBlocker` blocked-state behaviour when a form is saved elsewhere: from the snippet; not run.
10. The claim that `ensureQueryData` returns cached data when fresh: from TanStack Query general knowledge; not checked in the fetched docs.
11. Statement that the session query is `["session"]`: from the research plan §1 and `lib/auth/store.ts` summary; the exact key line was not re-read in this session.

### 20.4 Open questions for the owner

1. Should `?next=` be kept after a 401 (which means changing `lib/auth/store.ts:63-66` to build the URL from the current location)? Recommended yes.
2. Should platform and member routes live in one registry, or should the platform area be a separate route tree with its own guard? Today it is one tree with a path check (`AppShell.tsx:146-155`).
3. Is a feature-flag system planned? If not, section 13's flag column stays empty and the registry only needs user, permission and org.
4. Should the pending bar and the unsaved-changes guard be built now, or after [07] defines form states?
5. Do operators ever share order links by order number? If yes, a lookup route (`/orders/by-number/:n`) is needed (section 8, point 6).
6. Should retired paths get redirects (section 6.3)? Are there any links in n8n workflows or outside emails that use old paths?
