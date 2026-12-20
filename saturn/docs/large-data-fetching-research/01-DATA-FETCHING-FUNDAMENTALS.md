# 01 — Data-Fetching Fundamentals

**Scope.** This document covers how data gets from a server to the screen, before pagination, caching or rendering optimisation come into play. It explains the request lifecycle and the Fetch API contract. It covers the five rendering strategies (CSR, SSR, SSG, ISR, streaming SSR) and the loading strategies (eager, lazy, on-demand, progressive). It covers prefetching and preloading, parallel and sequential fetching, request waterfalls, conditional and dependent queries, deduplication, coalescing and batching, incremental delivery (`@defer`/`@stream`) and partial fetching. It ends with the client side of search: debouncing, throttling, cancellation, race conditions, search-as-you-type and autocomplete. Pagination, caching, rendering performance, server and database work, real-time transport and retry policy each have their own document (see [Related documents](#14-related-documents)).

**Last verified:** 2026-12-12

**Versions covered**

| Technology | Version checked on 2026-12-12 | How it was checked |
|---|---|---|
| React | 19.3.x (19.3.0 released 2026-09-09; npm `latest` = 19.3.1) | react.dev/versions, `npm view react version` |
| React in SATURN | **18.3.1** (`apps/web`) | `apps/web/node_modules/react/package.json` |
| TanStack Query | v5, npm `latest` = 5.108.7; SATURN's lockfile resolves 5.107.1 | `npm view`, SATURN `node_modules` |
| Next.js | 16.5.1 (App Router) | nextjs.org/blog, `npm view next version` |
| Node.js | 26 "Lithium" is the newest LTS line; 24 and 22 are also listed as LTS | nodejs.org/en/about/previous-releases |
| graphql-js | 17.1.0 | `npm view graphql version`, graphql.org blog |

**How to read this document.** **Docs say** marks a statement taken from an official page that was fetched; the page is linked next to it. **Recommendation** marks engineering judgement. Code blocks are labelled `// Illustrative` (not run) or `// Tested: …` (run or type-checked, with how).

> **SATURN context.** SATURN's console (`apps/web`) is a Vite + React 18.3.1 single-page app with TanStack Query 5 and React Router 7. That is client-side rendering. The SSR, SSG, ISR and streaming sections are reference material for SATURN; the request lifecycle, Fetch, parallel/dependent queries, deduplication, prefetching and search sections apply to it directly. APIs marked **React 19 only** are not available there: `react-dom@18.3.1` exports no `preload`/`preinit`/`preconnect`/`prefetchDNS`, and `react@18.3.1` exports no `use` or `cache` (checked with `node -e` against the installed packages). How this maps onto SATURN's architecture is covered in `./08-PRODUCTION-ARCHITECTURE.md`.

---

## Table of contents

1. [The request lifecycle, end to end](#1-the-request-lifecycle-end-to-end)
2. [Fetch API essentials](#2-fetch-api-essentials)
3. [Rendering strategies: CSR, SSR, SSG, ISR, streaming SSR](#3-rendering-strategies-csr-ssr-ssg-isr-streaming-ssr)
4. [Loading strategies: eager, lazy, on-demand, progressive](#4-loading-strategies-eager-lazy-on-demand-progressive)
5. [Preloading and prefetching](#5-preloading-and-prefetching)
6. [Parallel vs sequential fetching and request waterfalls](#6-parallel-vs-sequential-fetching-and-request-waterfalls)
7. [Conditional and dependent queries](#7-conditional-and-dependent-queries)
8. [Deduplication, coalescing and batching](#8-deduplication-coalescing-and-batching)
9. [Data streaming (concept)](#9-data-streaming-concept)
10. [Incremental delivery: GraphQL `@defer` and `@stream`](#10-incremental-delivery-graphql-defer-and-stream)
11. [Partial data fetching](#11-partial-data-fetching)
12. [Client side of search](#12-client-side-of-search)
13. [Which fetch pattern for which situation](#13-which-fetch-pattern-for-which-situation)
14. [Related documents](#14-related-documents)
15. [Sources](#15-sources)
16. [Open questions / unverified](#16-open-questions--unverified)

---

## 1. The request lifecycle, end to end

### What

Every fetch, whether a page navigation or a `fetch('/v1/orders')`, goes through the same stages: name resolution, connection setup, request, server work, response transfer, parsing and rendering. Every technique in this document removes, overlaps or reorders one of these stages.

### How it works

```mermaid
flowchart LR
  A[DNS lookup] --> B[TCP handshake]
  B --> C[TLS handshake]
  C --> D[HTTP request sent]
  D --> E[Server work:<br/>routing, auth, DB, render]
  E --> F[First byte: TTFB]
  F --> G[Body download:<br/>chunked/streamed]
  G --> H[Parse:<br/>HTML/JSON]
  H --> I[Render:<br/>style, layout, paint]
  I --> J[Hydrate / attach handlers:<br/>interactive]
```

**Docs say** ([MDN, How browsers work](https://developer.mozilla.org/en-US/docs/Web/Performance/Guides/How_browsers_work)):

| Stage | What happens | Cost noted by MDN |
|---|---|---|
| DNS | Hostname → IP. Usually cached after the first visit. | Needed "for each unique hostname the requested page references." |
| TCP | Three-way handshake. | Three messages before the request can be sent. |
| TLS | Key exchange and certificate check. | "A full TLS 1.3 handshake takes one round trip … a full TLS 1.2 handshake takes two." A new TCP connection plus TLS takes two round trips (TLS 1.3) or three (TLS 1.2) before the request. |
| Request → first byte | Server work, then headers and the first body bytes. | TTFB is the time from the request to "the receipt of this first packet of HTML." |
| Body | TCP slow start: the congestion window roughly doubles each round trip. | "The first chunk of content is usually 14KB of data." |
| Parse | HTML → DOM, CSS → CSSOM. The preload scanner fetches CSS/JS/fonts it finds ahead of the parser. Scripts without `async`/`defer` block parsing. | — |
| Render | Render tree → layout → paint. | Main-thread work per frame must stay under 16.67 ms for smooth scrolling. |
| Interactive | JS must parse, compile and run before handlers work. | A busy main thread can't respond within 50 ms. |

**Docs say** ([web.dev, Optimize TTFB](https://web.dev/articles/optimize-ttfb)): most sites should aim for a TTFB of 0.8 s or less. Redirects add latency to navigation requests. A CDN, streaming markup and `103 Early Hints` are the main levers. TTFB is not a Core Web Vital.

### What this means for data fetching

- **Each new origin costs a connection.** Calling an API on another origin (for example `api.example.com` from `app.example.com`) costs DNS + TCP + TLS before the first byte of the first call. `preconnect` moves that cost earlier (see [§5.1](#51-resource-hints-preconnect-dns-prefetch-preload-modulepreload-prefetch)).
- **Each sequential request costs at least one round trip.** That is why waterfalls hurt more on high-latency mobile links (see [§6](#6-parallel-vs-sequential-fetching-and-request-waterfalls)).
- **Parse and render are on the client's CPU.** A large JSON body costs download time and then main-thread parse time. Parse cost and Web Workers are covered in `./04-FRONTEND-RENDERING-OPTIMIZATION.md`. Payload reduction is covered in `./05-BACKEND-AND-DATABASE-OPTIMIZATION.md`.
- **HTTP/1.1 vs HTTP/2 vs HTTP/3** (connection reuse, multiplexing) is owned by `./05-BACKEND-AND-DATABASE-OPTIMIZATION.md`. How to measure each stage (DevTools Timing, Navigation/Resource Timing) is owned by `./09-PERFORMANCE-BENCHMARKING.md`.

---

## 2. Fetch API essentials

### What

`fetch()` is the standard HTTP client in browsers and in Node.js. **Docs say** ([Node.js globals](https://nodejs.org/api/globals.html)): Node's `fetch` was added in v17.5.0, left the flag in v18.0.0, became stable in v21.0.0, and is built on undici.

### How it works: the four rules people get wrong

**Rule 1. `fetch()` does not reject on HTTP errors.** **Docs say** ([MDN, Using Fetch](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch)): "The `fetch()` function will reject the promise on some errors, but not if the server responds with an error status like `404`." It rejects on network errors or a bad scheme. A 404 or 500 *fulfils* with a `Response` whose `ok` is `false`. "The `Response.ok` property returns `true` if the status is in the 200 range." You have to check it yourself.

**Rule 2. A body is a stream and can be read once.** **Docs say** (MDN, Using Fetch): bodies are `ReadableStream`s; once read, the stream is *disturbed* "and nothing else can read from the stream." [`Response.bodyUsed`](https://developer.mozilla.org/en-US/docs/Web/API/Response/bodyUsed) tells you whether it has been read. To read twice, call `response.clone()` *before* the first read. In our test, a second `res.text()` rejected with `TypeError` (Node 24.19.0).

**Rule 3. Cancellation is through `AbortSignal`.** **Docs say** (MDN, Using Fetch): pass `signal`; calling `controller.abort()` makes `fetch()` reject with an `AbortError`. If the abort happens after the response arrived but before the body was read, reading the body rejects with `AbortError`. [`AbortController.abort()`](https://developer.mozilla.org/en-US/docs/Web/API/AbortController) "is able to abort fetch requests, consumption of any response bodies, and streams."

**Rule 4. There is no default timeout you control. Add one.** **Docs say** ([MDN, `AbortSignal.timeout()`](https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/timeout_static)):
- `AbortSignal.timeout(ms)` aborts with a `TimeoutError` `DOMException`. A user or caller abort gives `AbortError`, so you can tell them apart by `err.name`.
- "The timeout is based on active rather than elapsed time." It pauses in a suspended worker or while the page is in the back/forward cache.
- It cannot be cancelled. For guaranteed early cleanup, use `AbortController` + `setTimeout` + `clearTimeout`.
- MDN dates its availability across browsers to April 2024. In Node it was added in v17.3.0 / v16.14.0 ([Node.js globals](https://nodejs.org/api/globals.html)).

**Docs say** ([MDN, `AbortSignal.any()`](https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/any_static)): `AbortSignal.any([a, b])` aborts when any input aborts. Its `reason` is the reason of the first one to abort. MDN dates its availability across browsers to March 2024. In Node it was added in v20.3.0 / v18.17.0 ([Node.js globals](https://nodejs.org/api/globals.html)). Aborting the combined signal does not abort its inputs.

**Credentials.** **Docs say** (MDN, Using Fetch): "By default, credentials are only included in same-origin requests" (`credentials: 'same-origin'`). Use `'include'` for cookie-authenticated cross-origin APIs; CORS must allow it.

**Priority.** **Docs say** ([web.dev, Fetch Priority](https://web.dev/articles/fetch-priority)): `fetch()` accepts `priority: 'high' | 'low' | 'auto'`; it is a hint, not a directive. Lower it for background requests and leave interactive requests at the default.

### Example: a correct JSON fetch helper

```ts
// Tested: node v24.19.0 against a local node:http server
// (404 → HttpError, timeout → TimeoutError, caller abort → AbortError,
//  second body read → TypeError; headers passed as object, Headers and [k, v][]
//  all arrive; Accept defaults to application/json and can be overridden)
export class HttpError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(status: number, body: string) {
    super(`HTTP ${status}`);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
  }
}

export async function fetchJson<T>(
  url: string,
  { signal, timeoutMs = 10_000, ...init }: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  // Combine the caller's signal (unmount, newer search, navigation) with a timeout.
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  // new Headers() accepts every HeadersInit form (plain object, Headers, [k, v][]).
  // Spreading `...init.headers` would silently drop a Headers object or an array,
  // and with it an Authorization header.
  const headers = new Headers(init.headers);
  if (!headers.has('Accept')) headers.set('Accept', 'application/json');

  const res = await fetch(url, { ...init, headers, signal: combined });
  if (!res.ok) {
    // The server answered with 4xx/5xx. fetch() did NOT reject; we must.
    // Read the body once, as text, so error JSON and HTML error pages both work.
    throw new HttpError(res.status, await res.text());
  }
  return (await res.json()) as T;
}
```

### Trade-offs and limitations

- `res.json()` parses the whole body in memory on the main thread. For very large or open-ended bodies, stream instead (concept in [§9](#9-data-streaming-concept), implementation in `./06-REALTIME-AND-STREAMING-DATA.md`).
- A timeout that is too short turns slow successes into failures. What to do after a timeout (retry, backoff, `Retry-After`, idempotency) is policy and is owned by `./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md`.
- **Recommendation:** use one shared helper like the one above in the whole app, so the `ok` check, timeout and error type are never forgotten. Pass the `signal` your data library gives you (see [§12.4](#124-search-as-you-type-with-tanstack-query)).

---

## 3. Rendering strategies: CSR, SSR, SSG, ISR, streaming SSR

These strategies answer one question: **where and when is the HTML produced, and so where and when must the data be fetched?** Definitions follow [web.dev, Rendering on the Web](https://web.dev/articles/rendering-on-the-web) (last updated 2026-01-05). Next.js semantics are from the Next.js 16.5 docs.

### 3.1 Client-side rendering (CSR)

**What.** **Docs say** (web.dev): "Rendering an app in a browser, using JavaScript to modify the DOM." The server sends an almost empty HTML shell and a JS bundle. The bundle fetches data and renders.

**How it works.**
1. HTML shell → download JS → parse and execute.
2. The app mounts and starts data requests (from effects, a router loader, or a data library).
3. Data arrives → render → interactive.

Without prefetching, data requests start only after the JS has loaded and run. That is a built-in waterfall: HTML → JS → data.

**When to use.** Authenticated dashboards and admin consoles (SATURN), where SEO does not matter, sessions are long and most navigations are client-side.

**When not to.** Public, SEO-sensitive or first-visit-critical pages on slow devices.

**Trade-offs.** **Docs say** (web.dev): "the amount of JavaScript required tends to grow as an application grows, which can impact a page's INP"; the mitigations are code-splitting, lazy-loading and app-shell caching. **Recommendation:** in a CSR app, start critical data requests as early as possible, in the router loader or at module scope in the route chunk, not in a deep child's effect. That removes the "JS → mount → effect → fetch" delay (see [§5.3](#53-data-prefetching-with-tanstack-query-v5)).

### 3.2 Server-side rendering (SSR)

**What.** **Docs say** (web.dev): "Rendering an app on the server to send HTML, rather than JavaScript, to the client." Data is fetched on the server for each request. With React, the client then *hydrates*, attaching handlers to the existing DOM.

**How it works.** Request → the server fetches data (close to the database, so round trips are short) → renders HTML → sends it → the browser paints → JS loads → hydration → interactive.

**When to use.** Personalised or frequently changing pages that must show content on first paint (product pages with live stock, search results pages).

**Trade-offs.**
- **Docs say** (web.dev): SSR generally gives a fast FCP, but "generating pages on the server takes time, which can increase your page's TTFB". It needs server compute and often caching.
- Hydration: **docs say** (web.dev) rehydration "can have a significant negative impact on TBT and INP, even if it improves FCP". A page can look ready while none of its interactive features work yet.
- Non-streaming SSR is all-or-nothing: the slowest query sets the TTFB. Streaming SSR ([§3.5](#35-streaming-ssr)) removes that.

### 3.3 Static site generation (SSG)

**What.** **Docs say** (web.dev): static rendering generates HTML at build time, usually one file per URL, which can be served from a CDN. In Next.js App Router, routes whose data is known at build time are prerendered, and `generateStaticParams` lists which dynamic URLs to prerender ([Next.js ISR guide](https://nextjs.org/docs/app/guides/incremental-static-regeneration)).

**How it works.** All data fetching happens at build time. A request is a file read from a CDN edge. Data cost per request is zero.

**When to use.** Marketing pages, docs, catalogue pages that rarely change.

**When not to.** Per-user data, or data that must be fresh to the minute.

**Trade-offs.** **Docs say** (web.dev): it gives "a consistently fast TTFB", but you "must generate individual HTML files for every possible URL", which is hard for large or unpredictable URL spaces. Content is as stale as the last build. ISR addresses both problems.

### 3.4 Incremental static regeneration (ISR)

**What.** Static pages that regenerate after deployment, on a timer or on demand, without a full rebuild.

**How it works in Next.js 16 (previous caching model, without Cache Components).** **Docs say** ([Next.js ISR guide](https://nextjs.org/docs/app/guides/incremental-static-regeneration), updated 2026-10-14):

```tsx
// Illustrative — Next.js 16 App Router, without cacheComponents
export const revalidate = 60; // invalidate at most once every 60 s

export async function generateStaticParams() {
  const posts: { id: number }[] = await fetch('https://api.example.com/posts').then((r) => r.json());
  return posts.map((p) => ({ id: String(p.id) }));
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const post = await fetch(`https://api.example.com/posts/${id}`).then((r) => r.json());
  return <article>{post.title}</article>;
}
```

The guide describes the sequence:
1. Pages listed by `generateStaticParams` are prerendered at build time.
2. Requests are served from the cache.
3. After 60 s, the next request **still gets the stale page**.
4. That request triggers a background regeneration.
5. Once regeneration succeeds, later requests get the new page.

An unlisted id is generated on demand (controlled by `dynamicParams`). This is stale-while-revalidate at page level.

- **On-demand revalidation:** `revalidatePath('/posts')` or `revalidateTag('posts', 'max')` from a Server Action or Route Handler. **Docs say** ([Next.js 16 blog](https://nextjs.org/blog/next-16)): in Next.js 16, `revalidateTag()` takes a `cacheLife` profile as the second argument, and the one-argument form is deprecated. The new `updateTag()` (Server Actions only) gives read-your-writes: the entry is expired and fresh data is read in the same request.
- **Caveats (docs say, ISR guide):** ISR needs the Node.js runtime and is not supported with static export. The lowest `revalidate` among a route's fetches wins. A `fetch` with `revalidate: 0` or `no-store` makes the route dynamic. With several instances, the default file-system cache is **per instance**, so on-demand revalidation only reaches the instance that got the call; use a shared cache handler. Failed regenerations keep serving the last good page. The `x-nextjs-cache` header shows `HIT`/`STALE`/`MISS`/`REVALIDATED`.

**What changed across Next.js 14 → 15 → 16** (verify against your version before relying on defaults):

| Version | Default behaviour (docs say) |
|---|---|
| 14 | App Router cached `fetch` and `GET` Route Handlers by default (as described in the [Next.js 15 blog](https://nextjs.org/blog/next-15)). |
| 15 | "`fetch` requests, `GET` Route Handlers, and client navigations are no longer cached by default." The Client Router Cache's `staleTime` for page segments became 0. |
| 16 | **Cache Components** (`cacheComponents: true`) is the new opt-in model. "All dynamic code … is executed at request time by default"; caching is explicit with `'use cache'` + `cacheLife` + `cacheTag`. `revalidateTag(tag, profile)`; `updateTag`, `refresh` are new. `middleware.ts` is renamed `proxy.ts`. Node.js 20.9+ is required ([Next.js 16 blog](https://nextjs.org/blog/next-16)). |
| 16.x (current docs) | "New App Router apps created with the recommended `create-next-app` defaults already have Cache Components and Partial Prefetching enabled." Both "will be enabled everywhere in the next major release" ([Next.js caching](https://nextjs.org/docs/app/getting-started/caching), updated 2026-12-03). |

**ISR under Cache Components.** **Docs say** (Next.js caching): with dynamic params, URLs listed by `generateStaticParams` are prerendered. Any other URL "is served the App Shell instantly, then upgraded in the background with its now-known params and cached for the next visitor." The full walkthrough is a separate guide, *ISR with Cache Components*, which was not fetched for this document.

**When to use.** Large catalogues (100k product pages) where most traffic hits a small hot set and minutes of staleness are acceptable.

**When not to.** Stock counts or prices that must be exact at checkout. Read those at request time (stream them, see below), or invalidate on every write with `updateTag`/`revalidateTag`.

**Trade-offs.** **Docs say** (ISR guide): "We recommend setting a high revalidation time… If you need more precision, consider using on-demand revalidation." Background regeneration counts as compute on per-request-billed platforms. Cache design, invalidation and stampedes in general are owned by `./03-CACHING-AND-STATE-MANAGEMENT.md`.

### 3.5 Streaming SSR

**What.** The server sends HTML in chunks as each part becomes ready, instead of waiting for the slowest query. With React, the chunk boundaries are `<Suspense>` boundaries.

**How it works (React).**
- **Docs say** ([React 18 release post](https://react.dev/blog/2022/03/29/react-v18)): React 18 added `renderToPipeableStream` (Node streams) and `renderToReadableStream` (Web Streams: Deno, edge runtimes), "with full support for streaming Suspense on the server", plus selective hydration. **Both APIs exist in React 18**, so they are not 19-only.
- **Docs say** ([`renderToPipeableStream`](https://react.dev/reference/react-dom/server/renderToPipeableStream)):
  - "The part of your app outside of any `<Suspense>` boundaries is called *the shell*."
  - `onShellReady` fires when the shell is rendered. Set the status code and call `pipe()` there.
  - For boundaries that are still loading, React first sends the fallback's HTML. When the data is ready, it sends "the remaining HTML along with an inline `<script>` tag that replaces the loading fallback."
  - `onShellError` fires if the shell fails, before any bytes were sent, so you can send a fallback shell and an error status.
  - `onAllReady` fires when everything is rendered. Use it "for crawlers and static generation"; streaming from there gives no progressive loading.
  - `abort()` (for example from a timeout) flushes the remaining fallbacks and lets the client render the rest.
- **Docs say** ([`renderToReadableStream`](https://react.dev/reference/react-dom/server/renderToReadableStream)): it returns a Promise of a stream; the Promise rejects if the shell fails. `await stream.allReady` waits for everything (the crawler mode). `signal` aborts server rendering.
- **Docs say** ([Suspense](https://react.dev/reference/react/Suspense)):
  - What activates a boundary: `lazy` code, reading a Promise with `use`, stylesheets with `precedence`, and a large boundary's HTML still streaming. "Suspense does not detect when data is fetched inside an Effect or event handler."
  - If a component throws on the server, React sends the nearest fallback and retries on the client.
  - "React reveals suspended content at most once every 300ms," so boundaries that become ready within that window are revealed together.

```tsx
// Illustrative — Node + Express-style handler, React 18 or 19
import { renderToPipeableStream } from 'react-dom/server';

app.get('*', (req, res) => {
  let didError = false;
  const { pipe, abort } = renderToPipeableStream(<App url={req.url} />, {
    bootstrapScripts: ['/assets/client.js'],
    onShellReady() {
      res.statusCode = didError ? 500 : 200; // status is fixed from here on
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      pipe(res);
    },
    onShellError() {
      res.statusCode = 500;
      res.send('<!doctype html><p>Something went wrong</p>');
    },
    onError(err) {
      didError = true;
      console.error(err);
    },
  });
  setTimeout(() => abort(), 10_000); // give up on slow boundaries; client finishes them
});
```

**How it works (Next.js App Router).**
- **Docs say** ([`loading.js`](https://nextjs.org/docs/app/api-reference/file-conventions/loading)): `loading.js` wraps the segment's `page.js` (and nested layouts below it) in a `<Suspense>` boundary, but not the same segment's `layout.js`. Its fallback is prefetched, so navigation shows it immediately.
- If a layout reads uncached or runtime data (`cookies()`, `headers()`, an uncached fetch), `loading.js` does not cover it. Without Cache Components, navigation blocks; with Cache Components, it is a build-time error unless that access is wrapped in its own `<Suspense>`.
- **Docs say** ([Next.js streaming guide](https://nextjs.org/docs/app/guides/streaming), updated 2026-12-01): sibling `<Suspense>` boundaries "stream independently … in whatever order" their data resolves. Nested boundaries give a progressive reveal.
- The guide recommends pushing `await params` / `cookies()` / fetches *down* into the component that needs them, so more of the page is in the static shell.

**The HTTP contract (docs say, Next.js streaming guide):**
- **The status code and headers are fixed once streaming starts.** A `notFound()` after that point becomes a `noindex` meta tag inside a 200 response, and a `redirect()` becomes a client-side redirect. Check existence *before* the first boundary, or in Proxy.
- **Buffering kills streaming.** Nginx buffers by default (set `X-Accel-Buffering: no`). CDNs and some serverless platforms may buffer; AWS Lambda needs response streaming mode enabled. gzip/Brotli can hold chunks back. Safari/WebKit buffers until 1024 bytes have arrived.
- **Bots.** HTML-limited bots get the complete document: Next.js waits for the full render or metadata instead of streaming progressively.
- **Web Vitals.** Streaming lowers TTFB to the shell render time and decouples FCP from data time. An LCP element *inside* a boundary waits for that boundary, so keep LCP elements in the shell. Skeletons should match the final size to avoid CLS. Each boundary is a hydration unit, which helps INP through selective hydration.

**Timeline: blocking SSR vs streaming SSR**

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant S as Server (React SSR)
  participant F as Fast data (header, 50 ms)
  participant D as Slow data (orders, 1500 ms)

  Note over B,D: Blocking SSR (renderToString-style): first byte waits for the slowest query
  B->>S: GET /dashboard
  par
    S->>F: query
    F-->>S: 50 ms
  and
    S->>D: query
    D-->>S: 1500 ms
  end
  S-->>B: 200 + full HTML (TTFB ≈ 1500 ms + render)

  Note over B,D: Streaming SSR: shell first, each Suspense boundary when ready
  B->>S: GET /dashboard
  S->>F: query
  S->>D: query (started at the same time)
  F-->>S: 50 ms
  S-->>B: 200 + shell HTML + Suspense fallbacks (TTFB ≈ shell render)
  Note over B: Paints shell + skeleton, downloads JS/CSS found in the first chunk
  D-->>S: 1500 ms
  S-->>B: chunk: orders HTML + inline script that swaps the fallback
  Note over B: Swap happens without waiting for hydration, boundary hydrates on its own
```

**When to use.** Any SSR page with a mix of fast and slow data, such as dashboards (KPIs fast, analytics slow) or product pages (details fast, recommendations slow).

**When not to.** Where an intermediary buffers responses and you can't change it. Where the status code must reflect data that is only known late.

**Trade-offs.** Too many boundaries cause UI "popcorn". **Docs say** (Suspense): "Suspense boundaries should not be more granular than the loading sequence that you want the user to experience." Fallback design and Suspense mechanics on the client are owned by `./04-FRONTEND-RENDERING-OPTIMIZATION.md`.

### 3.6 Partial Prerendering (Next.js 16 term)

**Docs say** ([Next.js caching](https://nextjs.org/docs/app/getting-started/caching)): with Cache Components, static content, `'use cache'` results and `<Suspense>` fallbacks become a **static shell** served from the CDN, and request-time parts stream into it. "This rendering approach is called Partial Prerendering (PPR), the default behavior with Cache Components." It combines SSG/ISR for the shell with streaming SSR for the dynamic holes in one response.

### 3.7 Comparison: rendering strategies

| | CSR | SSR (blocking) | SSG | ISR | Streaming SSR / PPR |
|---|---|---|---|---|---|
| Where is the HTML made? | Browser | Server, per request | Build | Build + background regeneration | Server per request; the PPR shell is prerendered |
| When is data fetched? | After JS runs | Before the first byte | At build | At build / on revalidation | Shell early; each boundary when ready |
| TTFB | Fast (static shell) | Slowest query + render | Fastest (CDN) | Fastest (CDN), except a regeneration miss | Shell render time (PPR: CDN) |
| First content | After JS + data | At first paint | At first paint | At first paint | Shell at first paint, data progressively |
| Data freshness | Live | Live | Build time | Bounded by `revalidate` / tags | Live for dynamic holes |
| Per-request server cost | API only | Full render | ~0 | ~0 + regenerations | Render of dynamic parts |
| SEO without JS | Poor | Good | Good | Good | Good (bots get the complete page) |
| Status code reflects data | n/a (API) | Yes | Build time | Yes (prebuilt) | Only before streaming starts |
| Main risk | JS growth → INP; HTML → JS → data waterfall | Slow TTFB; hydration cost | Build time; staleness | Per-instance cache; staleness window | Buffering proxies; status fixed at 200 |
| Typical fit | Admin console (SATURN) | Personalised pages | Docs, marketing | Large catalogues | Dashboards, product pages |

The TTFB and freshness cells summarise the cited docs. They are not benchmark results. How to measure them is covered in `./09-PERFORMANCE-BENCHMARKING.md`.

---

## 4. Loading strategies: eager, lazy, on-demand, progressive

These describe **when** a resource (code or data) is requested relative to when it is needed.

### 4.1 Eager loading

**What.** Request it at startup or route entry, whether or not the user will need it.

**How.** Fire the request in the route loader, at module scope, or in a parent component, before the consumer renders. **Docs say** ([react.dev, `use`](https://react.dev/reference/react/use)): "Ideally, Promises are created before rendering, such as in an event handler, a route loader, or a Server Component… Fetching lazily in render delays network requests and can create waterfalls." **Docs say** ([TanStack Query, prefetching](https://tanstack.com/query/latest/docs/framework/react/guides/prefetching)): in a router loader, start non-critical data without awaiting it (`void queryClient.query(…).catch(noop)`), and `await` critical data so the router's error handling sees failures.

```tsx
// Tested: tsc 5.9.3 --noEmit against @tanstack/react-query 5.107.1 + react-router-dom 7.18.5 (type-check only)
import { noop, QueryClient, queryOptions } from '@tanstack/react-query';
import { createBrowserRouter } from 'react-router-dom';

// getJson = the fetchJson helper from §2 (checks res.ok, passes signal); OrdersPage = the route component.
export const queryClient = new QueryClient();

const meQuery = queryOptions({
  queryKey: ['me'],
  queryFn: ({ signal }) => getJson<{ id: string }>('/v1/me', signal),
  staleTime: 5 * 60_000, // without a staleTime (default 0) the page's useQuery would refetch on mount
});
const ordersListQuery = queryOptions({
  queryKey: ['orders', 'list', { status: 'new' }],
  queryFn: ({ signal }) => getJson<{ id: string }[]>('/v1/orders?status=new&limit=50', signal),
  staleTime: 30_000,
});

export const router = createBrowserRouter([
  {
    path: '/orders',
    loader: async () => {
      void queryClient.query(meQuery).catch(noop); // eager, non-critical: start, don't block
      await queryClient.query(ordersListQuery);    // eager, critical: route waits; errors reach errorElement
      return null;
    },
    Component: OrdersPage, // useQuery(ordersListQuery) → fresh cache hit (within staleTime), no second request
  },
]);
```

Both requests start when navigation starts, before `OrdersPage` mounts, instead of from inside it. The `staleTime` matters: with the default `0`, the cached data is already stale when the page mounts, so `useQuery` renders it and then refetches in the background (a second request). See [§5](#5-preloading-and-prefetching) and [03](./03-CACHING-AND-STATE-MANAGEMENT.md).

**When to use.** Data for the visible, above-the-fold UI. Small reference data that almost every screen uses (current user, permissions, organisation settings).

**When not to.** Large or rarely used data. It competes for bandwidth and connections with critical requests.

**Trade-off.** Lower latency when the data is used; wasted bytes and server load when it is not.

### 4.2 Lazy loading

**What.** **Docs say** ([MDN, Lazy loading](https://developer.mozilla.org/en-US/docs/Web/Performance/Guides/Lazy_loading)): "a strategy to identify resources as non-blocking (non-critical) and load these only when needed." For code, the mechanism is dynamic `import()` (code splitting). For media, it is `loading="lazy"` on `<img>`, `<iframe>`, `<video>` and `<audio>`. For anything else, it is `IntersectionObserver`.

**How.** The request starts when a trigger fires: the element nears the viewport, a tab opens, a row expands.

**When to use.** Below-the-fold sections, secondary tabs, heavy widgets (charts, maps, rich editors).

**When not to.** Above-the-fold content. Delaying the LCP element is counter-productive.

**Trade-offs.** **Docs say** ([TanStack Query, request waterfalls](https://tanstack.com/query/latest/docs/framework/react/guides/request-waterfalls)): code splitting "often introduces request waterfalls". A lazily loaded component that fetches its own data costs at least *JS chunk → data* round trips. React's `lazy` and code splitting are owned by `./04-FRONTEND-RENDERING-OPTIMIZATION.md`. Fixing the data side of that waterfall is in [§6.4](#64-how-to-detect-waterfalls-and-how-to-flatten-them).

### 4.3 On-demand fetching

**What.** Fetch only in response to an explicit user action (button, submit, expand), never automatically.

**How.** In TanStack Query: a query disabled with `enabled: false` (and triggered with `refetch()`), or `queryClient.query(...)` called in an event handler, or a mutation for writes. In plain code: call `fetch` in the handler.

**When to use.** Expensive or rate-limited endpoints (exports, reports, "check carrier status"), and data the user rarely needs.

**When not to.** Data that is very likely needed. Prefetch it on *intent* instead ([§5](#5-preloading-and-prefetching)).

**Trade-off.** Minimum load, but the user always waits a full round trip after acting.

### 4.4 Progressive loading

**What.** Show something useful first, then refine: shell → summary → details; first page → more pages; low-res → high-res; counts → rows.

**How.** Streaming SSR boundaries ([§3.5](#35-streaming-ssr)). Separate queries for the summary and the detail. `@defer`/`@stream` in GraphQL ([§10](#10-incremental-delivery-graphql-defer-and-stream)). Pagination and infinite lists (owned by `./02-PAGINATION-AND-INFINITE-SCROLLING.md`). Streaming response bodies (owned by `./06-REALTIME-AND-STREAMING-DATA.md`).

**When to use.** Whenever part of the data is much cheaper than the whole. For example, an order list header and total count come before 10,000 rows.

**Trade-off.** More requests or boundaries to coordinate. Layout shift if placeholders don't reserve space. Policy for partial and empty UI states is owned by `./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md`.

---

## 5. Preloading and prefetching

Two different ideas that are often confused:

- **Preload:** a resource *the current page* will need soon. Start it now, at high priority.
- **Prefetch:** a resource a *likely next* page or interaction will need. Start it in idle time, at low priority, and keep it in a cache.

### 5.1 Resource hints: `preconnect`, `dns-prefetch`, `preload`, `modulepreload`, `prefetch`

**Docs say** ([MDN, Speculative loading](https://developer.mozilla.org/en-US/docs/Web/Performance/Guides/Speculative_loading); [`rel=preload`](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/rel/preload); [`rel=preconnect`](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/rel/preconnect); [`rel=modulepreload`](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/rel/modulepreload)):

| Hint | What it does | Cache it fills | Use for | Caution (docs) |
|---|---|---|---|---|
| `preconnect` | DNS + TCP + TLS to an origin ahead of time | Connection | The one or two critical cross-origin hosts (API, CDN) | "No benefit on same-origin requests." Preconnecting many hosts "can be counterproductive." |
| `dns-prefetch` | DNS only | DNS | Less critical cross-origin hosts | Small gain |
| `preload` (`as=…`) | High-priority download of a current-page subresource; does **not** execute it | Per-document memory cache | LCP image, critical font, data the first render needs (`as="fetch"`) | `font` and `fetch` need `crossorigin` set to match the request's mode. Preloading something unused wastes bandwidth. "Don't preload everything." |
| `modulepreload` | Download **and** parse/compile an ES module into the module map | Module map | Route-critical JS modules | Dependency preloading is browser-specific; list important dependencies explicitly. Baseline since Sept 2023. |
| `prefetch` | Low-priority download for future navigations | HTTP cache (disk) | Next page's assets or documents (same-site) | Blocked by `no-store`/`no-cache`. Cache partitioning makes it useless across top-level sites. Sent with `Sec-Purpose: prefetch`. |
| Speculation Rules | Prefetch or prerender whole documents | — | Likely next navigations (MPA) | Check that pages are safe to prerender. Replaces the deprecated `rel=prerender`. |

```html
<!-- Illustrative -->
<link rel="preconnect" href="https://api.example.com" crossorigin />
<link rel="preload" href="/v1/me" as="fetch" crossorigin="use-credentials" />
<link rel="modulepreload" href="/assets/orders-route.js" />
```

For `as="fetch"` preloads, the later `fetch()` must match the preload's URL, mode and credentials to reuse the response. **Recommendation:** verify in DevTools that the request is not made twice.

**`fetchpriority`.** **Docs say** ([web.dev, Fetch Priority](https://web.dev/articles/fetch-priority)): preload changes *discovery*, fetch priority changes *order*, and the two can be combined. Supported in Chrome/Edge 102, Firefox 132 and Safari 17.2 (per the page's badges).

### 5.2 React 19 resource APIs (React 19 only)

**Docs say** ([React 19 release post](https://react.dev/blog/2024/12/05/react-19); [`preload`](https://react.dev/reference/react-dom/preload)): React 19 added `prefetchDNS`, `preconnect`, `preload` and `preinit` in `react-dom`; the `preload` reference also points to `preloadModule`.
- `preload(href, { as, crossOrigin, fetchPriority, … })` hints a download. `as` is required. Equivalent calls (same `href`) are deduplicated.
- `preinit` downloads **and** executes or inserts the resource (scripts, stylesheets).
- On the server, `preload` only has an effect when called during render (or in an async context started by render); other calls are ignored.
- In the React 19 release post's example, the resulting `<link>` tags appear in the `<head>` in priority order (DNS prefetch, preconnect, preloads, script), not in call order ([React 19 release post](https://react.dev/blog/2024/12/05/react-19)).

```tsx
// Illustrative — React 19 only. react-dom@18.3.1 (SATURN) does not export these.
import { preconnect, preload } from 'react-dom';

function OrdersRoute() {
  preconnect('https://api.example.com');
  preload('https://cdn.example.com/fonts/inter.woff2', { as: 'font', crossOrigin: 'anonymous' });
  return <OrdersTable />;
}
```

**Recommendation for SATURN (React 18.3):** use static `<link>` tags in `index.html` or inject them from the router. Vite's own `modulepreload` handling may already cover JS chunks (see [Open questions](#16-open-questions--unverified)).

### 5.3 Data prefetching with TanStack Query v5

**API change to know.** **Docs say** ([TanStack Query, QueryClient reference](https://tanstack.com/query/latest/docs/reference/QueryClient); [Prefetching guide](https://tanstack.com/query/latest/docs/framework/react/guides/prefetching)):
- `queryClient.query(options)` is the current method. It resolves with the data or throws, and returns cached data without fetching if it is not stale under the given `staleTime`.
- It "replaces the deprecated `fetchQuery`". With `{ staleTime: 'static' }` it replaces the deprecated `ensureQueryData`. `prefetchQuery` is deprecated with the note "You can swallow errors with `.catch(noop)`." All three "will be removed in the next major version."
- `query()` has `retry: false` by default.

**Version:** `query()` is absent in `@tanstack/query-core@5.101.0` and present in `5.102.0` (published 2026-08-22). This was checked in the published type definitions; the docs give no version note. SATURN resolves 5.107.1, so it has `query()`. Code on older 5.x uses `prefetchQuery`/`ensureQueryData`, which still work.

**Where to prefetch (docs say, Prefetching guide):**
1. **Event handlers** (`onMouseEnter`, `onFocus`): prefetch on intent. "Prefetch only fires when data is older than the staleTime", so set one.
2. **In components:** `usePrefetchQuery` / `usePrefetchInfiniteQuery` when you want to prefetch alongside Suspense. You can't use `useSuspenseQueries` to prefetch, because it would block rendering.
3. **Router loaders:** for non-critical data, `void queryClient.query(opts).catch(noop)` (start, don't block, don't throw). For critical data, `await queryClient.query(opts)` without `noop`, so the router's error handling sees failures.
4. **Inside a query function**, for dependent data plus code splitting: start the child prefetch as soon as the parent result tells you what is needed.
5. **Priming:** if the data is already in hand, `queryClient.setQueryData(key, data)` instead of fetching.

```tsx
// Tested: tsc 5.9.3 --noEmit against @tanstack/react-query 5.107.1 + react-router-dom 7.18.5 + @types/react 18 (type-check only)
import { noop, queryOptions, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';

const orderQuery = (id: string) =>
  queryOptions({
    queryKey: ['orders', id],
    queryFn: ({ signal }) => getJson<{ id: string; total: number }>(`/v1/orders/${id}`, signal),
  });

export function OrderLink({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const prefetch = () => {
    // >= 5.102: query() replaces the deprecated prefetchQuery()
    void queryClient.query({ ...orderQuery(id), staleTime: 60_000 }).catch(noop);
  };
  return (
    <Link to={`/orders/${id}`} onMouseEnter={prefetch} onFocus={prefetch}>
      Order {id}
    </Link>
  );
}

// Same thing on TanStack Query < 5.102 (deprecated from 5.102, removed in the next major):
// queryClient.prefetchQuery({ ...orderQuery(id), staleTime: 60_000 })
```

`getJson` is the same helper as `fetchJson` in [§2](#2-fetch-api-essentials): it checks `res.ok` and passes `signal`. **Use the router's `<Link>`, not a plain `<a href>`.** In an SPA, a plain anchor triggers a full document navigation: the page reloads, the JS bundle restarts, and the in-memory `QueryClient` cache, including the entry just prefetched, is thrown away. `<Link to>` (React Router 7 in SATURN) navigates on the client, so the new route finds the prefetched data in the same cache. Sharing `queryOptions` between the prefetch and the `useQuery` call guarantees the same key and function, so the component finds the prefetched entry.

### 5.4 Next.js `<Link>` prefetching

**Docs say** ([Next.js Link](https://nextjs.org/docs/app/api-reference/components/link), updated 2026-12-03):
- Prefetching happens when a `<Link>` enters the viewport. If the prefetched data has expired by hover time, Next.js prefetches again. **Prefetching only runs in production.**
- `prefetch` values:
  - `"auto"` / `"shell"` / `null` (default): static routes are fully prefetched; dynamic routes are prefetched down to the nearest `loading.js`. With Partial Prefetching enabled, the default prefetches the route's **App Shell**.
  - `true` / `"prefetch"`: the full route, including cached content that depends on the link's URL (`searchParams`, `params`).
  - `"navigation"` (16.5+): with Partial Prefetching enabled, also renders content deferred with `navigation()`. With request data, that is a per-user, per-link server render. **Docs say:** without Partial Prefetching, it behaves like `true`.
  - `false`: never prefetch.
- Don't point `<Link>` at Route Handlers or downloads. Prefetching can run a handler before the click, which is harmful for side effects such as logout. Use a plain `<a>`.

**Docs say** ([Next.js 16 blog](https://nextjs.org/blog/next-16)): Next.js 16 rewrote the prefetch cache.
- **Layout deduplication:** a shared layout is downloaded once for many links.
- **Incremental prefetching:** only parts not already in cache are fetched.
- Prefetches are cancelled when a link leaves the viewport and re-run when their data is invalidated.
- The trade-off: "more individual prefetch requests, but with much lower total transfer sizes."

**Trade-off (recommendation).** `prefetch={true}` on hundreds of dynamic links (an order table) costs a server invocation each (**docs say**: "It costs a server invocation per prefetchable link"). Keep the default for lists, and use `true` for a few high-intent links.

### 5.5 Server-side preloading (React Server Components)

**Docs say** ([Next.js, Fetching data](https://nextjs.org/docs/app/getting-started/fetching-data)): to avoid a waterfall behind other blocking work, call the data function *without awaiting it* before the blocking work, then call it again in the consumer. The function must deduplicate: `fetch` is memoized automatically; for an ORM, wrap it in `React.cache` (**React 19 / RSC**); with Cache Components, use `'use cache'` / `'use cache: private'`.

```tsx
// Illustrative — Next.js App Router (React 19 server)
import { cache } from 'react';

export const getItem = cache(async (id: string) => db.item.findUnique({ where: { id } }));
export const preload = (id: string) => { void getItem(id); };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  preload(id);                                // starts now
  const isAvailable = await checkIsAvailable(); // runs while getItem is in flight
  return isAvailable ? <Item id={id} /> : null; // <Item> calls getItem(id) → same promise
}
```

**Docs say:** `React.cache` "is scoped to the current request only"; there is no sharing across requests.

### When to prefetch, when not to

| Prefetch when… | Don't prefetch when… |
|---|---|
| The probability of use is high (hover/focus, next wizard step, next page of a list) | Data is per-row and the list is long (N prefetches for 1 click) |
| The response is cacheable for at least the expected think time (`staleTime` > 0) | `staleTime` is 0. **Docs say** prefetch only fires when data is older than `staleTime`. With 0, data is always stale, so the prefetch always fires and the query refetches again when the component mounts: two requests instead of one |
| The endpoint is cheap or cached server-side | The endpoint is expensive, rate-limited or has side effects |
| The user is on a fast connection | Data-saver or metered connection (**recommendation**: respect it) |

---

## 6. Parallel vs sequential fetching and request waterfalls

### 6.1 What

- **Sequential (serial):** B starts after A finishes. Necessary only when B *needs* A's result.
- **Parallel:** A and B start together. Total time ≈ the slowest one, not the sum.
- **Request waterfall:** **docs say** ([TanStack Query, request waterfalls](https://tanstack.com/query/latest/docs/framework/react/guides/request-waterfalls)): "what happens when a request for a resource … does not start until *after* another request for a resource has finished." "Each waterfall represents at least one roundtrip to the server, unless the resource is locally cached." The guide's example: four sequential round trips at 250 ms each cost 1000 ms; flattening to two halves it.

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant API as API

  Note over C,API: Waterfall — total ≈ t(user) + t(orders) + t(stock)
  C->>API: GET /me
  API-->>C: user
  C->>API: GET /orders?org=…
  API-->>C: orders
  C->>API: GET /stock?skus=…
  API-->>C: stock

  Note over C,API: Parallel — total ≈ max(t(user), t(orders), t(kpis))
  par
    C->>API: GET /me
  and
    C->>API: GET /orders?org=…
  and
    C->>API: GET /kpis
  end
  API-->>C: user
  API-->>C: kpis
  API-->>C: orders
```

### 6.2 How it works: the JavaScript mechanics

A request starts **when `fetch()` is called**, not when it is awaited. Two `await`s in a row serialise; two calls followed by one `Promise.all` parallelise.

```ts
// Tested: node v24.19.0 — two 100 ms calls: sequential ≈ 202 ms, Promise.all ≈ 101 ms
const artist = await getArtist();  // starts, waits 100 ms
const albums = await getAlbums();  // only now starts, waits 100 ms → ~200 ms

const [artist2, albums2] = await Promise.all([getArtist(), getAlbums()]); // both start → ~100 ms
```

**`Promise.all` vs `Promise.allSettled`.** **Docs say** (Next.js, Fetching data): "If one request fails when using `Promise.all`, the entire operation will fail… you can use `Promise.allSettled` instead."

```ts
// Tested: node v24.19.0 — allSettled → ['fulfilled','rejected']; all → rejects with HttpError
const results = await Promise.allSettled([
  fetchJson<Kpis>('/v1/kpis'),
  fetchJson<Order[]>('/v1/orders?limit=20'),
]);
const kpis = results[0].status === 'fulfilled' ? results[0].value : null;     // render what succeeded
const orders = results[1].status === 'fulfilled' ? results[1].value : [];
```

| Use | When |
|---|---|
| `Promise.all` | All results are required to render anything; fail fast. |
| `Promise.allSettled` | Independent widgets; show partial data and per-widget errors. |

`Promise.all` does **not** cancel the other requests when one fails. They keep running. If you want them stopped, share one `AbortController` and abort it in the `catch`. Partial-failure policy is owned by `./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md`.

### 6.3 Parallel queries in TanStack Query

**Docs say** ([Parallel queries](https://tanstack.com/query/latest/docs/framework/react/guides/parallel-queries)):
- Several `useQuery` calls in one component already run in parallel; that needs "no extra effort".
- **Suspense caveat:** with `useSuspenseQuery`, "the first query would throw a promise internally and would suspend the component before the other queries run", so they run serially. Use `useSuspenseQueries`.
- **Dynamic count:** `useQueries({ queries: [...] })`.

**Docs say** ([`useQueries` reference](https://tanstack.com/query/latest/docs/framework/react/reference/useQueries)):
- `combine` merges results into one value and is structurally shared. It re-runs when its function reference changes, so pass a stable function or `useCallback`.
- Inline `select` inside `useQueries` types as `unknown`; define queries with `queryOptions`.

```tsx
// Tested: tsc 5.9.3 --noEmit against @tanstack/react-query 5.107.1 (type-check only)
import { queryOptions, useQueries, useSuspenseQueries } from '@tanstack/react-query';

const orderQuery = (id: string) =>
  queryOptions({
    queryKey: ['orders', id],
    queryFn: ({ signal }) => getJson<{ id: string; total: number }>(`/v1/orders/${id}`, signal),
  });

// Dynamic number of parallel queries, merged into one value
export function useOrders(ids: string[]) {
  return useQueries({
    queries: ids.map((id) => orderQuery(id)),
    combine: (results) => ({
      orders: results.flatMap((r) => (r.data ? [r.data] : [])),
      pending: results.some((r) => r.isPending),
      errors: results.flatMap((r) => (r.error ? [r.error] : [])),
    }),
  });
}

// With Suspense: one hook, so both requests start before the component suspends
export function useDashboard() {
  const [orders, stock] = useSuspenseQueries({
    queries: [
      { queryKey: ['kpi', 'orders'], queryFn: ({ signal }) => getJson<number>('/v1/kpi/orders', signal) },
      { queryKey: ['kpi', 'stock'], queryFn: ({ signal }) => getJson<number>('/v1/kpi/stock', signal) },
    ],
  });
  return { orders: orders.data, stock: stock.data };
}
```

The `combine` above is inline for brevity. Per the docs, hoist it to module scope (it has no dependencies) so it does not re-run on every render.

**Recommendation.** `useQueries` over 500 ids means 500 requests. If the server has a batch endpoint (`GET /v1/orders?ids=…`), one query against it is cheaper (see [§8.2](#82-request-coalescing-and-batch-fetching)).

**React 19 Suspense change.** **Docs say** ([React 19 upgrade guide](https://react.dev/blog/2024/04/25/react-19-upgrade-guide)): "when a component suspends, React will immediately commit the fallback of the nearest Suspense boundary without waiting for the entire sibling tree to render", then pre-warms suspended siblings in a later render. **Recommendation:** in React 19, don't rely on sibling components each calling `useSuspenseQuery` to start in parallel *during the first render pass*. Hoist the queries (one `useSuspenseQueries`, or prefetch in the parent or loader) so their start does not depend on render order. SATURN (React 18.3) is not affected, but the hoisted pattern is correct on both versions.

### 6.4 How to detect waterfalls and how to flatten them

**Sources of waterfalls (docs say, TanStack Query request waterfalls guide):**
1. Dependent queries in one component.
2. Several `useSuspenseQuery` calls in one component (with plain `useQuery` they would be parallel).
3. Nested components where "the parent does not render the child until its query is done."
4. Code splitting: lazy chunk → then the chunk's query.
5. In CSR in general: HTML → JS → data ([§3.1](#31-client-side-rendering-csr)).

**Detecting them (recommendations):**
- **DevTools Network panel, Waterfall column.** Requests that start exactly when another ends, staircase-shaped, are a waterfall. The **Initiator** column and stack show which code started each request. The TanStack guide also points to the Network tab.
- **Throttle the network** (DevTools "Slow 4G") so each round trip is visible.
- **Server-side:** distributed tracing spans that sit end-to-end instead of overlapping (`./09-PERFORMANCE-BENCHMARKING.md`).
- **Code review signals:** `await` followed by `await` with no data dependency; `if (isLoading) return <Spinner/>` *above* a child that fetches; a `useQuery` inside a `lazy()` component.

**Flattening techniques, roughly from cheapest to most structural:**

| Technique | Mechanism | Source |
|---|---|---|
| Start independent requests together | `Promise.all`, several `useQuery`, `useQueries`, `useSuspenseQueries` | §6.2–6.3 |
| Hoist queries | Move the child's query to the parent (or the route) so it starts with the parent's | TanStack waterfalls guide |
| Prefetch at the route | Router loader starts every query the route needs; components read from the cache. This is "render-as-you-fetch". | TanStack prefetching guide |
| Prefetch inside the parent's `queryFn` | When the parent result decides what the child needs | TanStack prefetching guide |
| Preload behind blocking work (RSC) | `void getItem(id)` before `await checkIsAvailable()` | Next.js fetching data |
| Flatten the API | One endpoint returns the dependent data (e.g. `getProjectsByUserEmail` instead of user → projects) | TanStack dependent-queries guide |
| Move the waterfall to the server | Server Components or BFF: dependent calls happen near the database, where round trips are short | TanStack waterfalls guide; BFF in `./05-BACKEND-AND-DATABASE-OPTIMIZATION.md` |

**Trade-off.** **Docs say** (TanStack): you don't need to remove every waterfall; focus on the high-impact ones. Hoisting couples a parent to its children's data needs, and prefetching moves code into the parent bundle.

---

## 7. Conditional and dependent queries

### 7.1 Conditional fetching: `enabled` and `skipToken`

**What.** Don't fetch until a condition holds (a search term is long enough, an id is selected, the user has permission).

**How (docs say, [TanStack Query, disabling queries](https://tanstack.com/query/latest/docs/framework/react/guides/disabling-queries)).** With `enabled: false`, the query:
- does not fetch on mount and does not refetch in the background;
- ignores `invalidateQueries`/`refetchQueries`;
- starts as `pending` + `fetchStatus: 'idle'` (or `success` if cached data exists);
- can still be fetched manually with `refetch()`.

**`isPending` vs `isLoading`.** A disabled query is `pending` (no data) but not fetching. Use `isLoading` (= `isPending && isFetching`) for spinners, or a disabled query shows a spinner forever.

**`skipToken`.** `queryFn: cond ? () => fetchX(arg) : skipToken` disables the query *and* keeps TypeScript narrowing (no `arg!`). It behaves like `enabled: false`, except that **`refetch()` fails with `Missing queryFn`**. Use `enabled: false` if you need manual `refetch()`.

### 7.2 Dependent queries

**What.** Query B needs a value from query A's result.

**How (docs say, [TanStack Query, dependent queries](https://tanstack.com/query/latest/docs/framework/react/guides/dependent-queries)).** Gate B on A's data. The status sequence for B is: `pending/idle` → (A resolves) → `pending/fetching` → `success/idle`. For a dynamic fan-out, `useQueries` with `queries: ids ? ids.map(...) : []`.

```tsx
// Tested: tsc 5.9.3 --noEmit against @tanstack/react-query 5.107.1 (type-check only)
import { skipToken, useQuery } from '@tanstack/react-query';

export function useCustomerOrders(email: string | undefined) {
  const customer = useQuery({
    queryKey: ['customers', 'by-email', email],
    queryFn: email
      ? ({ signal }) => getJson<{ id: string }>(`/v1/customers?email=${encodeURIComponent(email)}`, signal)
      : skipToken,
  });

  const customerId = customer.data?.id;
  const orders = useQuery({
    queryKey: ['orders', 'by-customer', customerId],
    queryFn: customerId
      ? ({ signal }) => getJson<unknown[]>(`/v1/orders?customerId=${customerId}`, signal)
      : skipToken,
  });

  return { customer, orders };
}
```

**When to use.** The dependency is real (you can't know B's key without A), and A is fast or usually cached.

**Trade-offs.** **Docs say:** "Dependent queries by definition constitutes a form of request waterfall, which hurts performance… it's always better to restructure the backend APIs so that both queries can be fetched in parallel." **Recommendation:** if A is "resolve an identifier" (email → id, slug → id), let the server accept the natural key (`/v1/orders?customerEmail=…`) and delete the dependency.

---

## 8. Deduplication, coalescing and batching

Terminology follows [RESEARCH_PLAN §4](./RESEARCH_PLAN.md#4-shared-terminology-all-documents-use-these-meanings): **deduplication** = identical requests in flight share one call. **Coalescing/batching** = *different* requests are merged into one call.

### 8.1 Request deduplication

**What.** Five components ask for `['orders', 42]` at the same time; one network request is sent.

**How it works, by layer:**

| Layer | Mechanism | Scope | Source |
|---|---|---|---|
| TanStack Query | Same query key = same `Query` object. If it is already fetching, `fetch()` returns the current promise instead of starting another, unless `cancelRefetch` is set and data exists. | One `QueryClient` (usually one tab) | Verified in source: `@tanstack/query-core@5.107.1` `src/query.ts`, `fetch()` ("Return current promise if we are already fetching"). The Caching guide does not describe this. |
| Next.js server `fetch` | "Identical `fetch` requests in a React component tree are memoized by default" | One server render | [Next.js, Fetching data](https://nextjs.org/docs/app/getting-started/fetching-data) |
| `React.cache` (RSC, React 19) | Memoizes a function per request | One server request | Next.js, Fetching data |
| React 19 `preload`/`preinit` | Same `href` calls are deduplicated | Document | [react.dev `preload`](https://react.dev/reference/react-dom/preload) |
| Hand-written | Map of in-flight promises keyed by request | Module | Below |

```ts
// Tested: node v24.19.0 — 3 concurrent get(1) → 1 HTTP request, same result object
export function dedupe<K, V>(load: (key: K) => Promise<V>, keyOf: (k: K) => string = String) {
  const inFlight = new Map<string, Promise<V>>();
  return (key: K): Promise<V> => {
    const k = keyOf(key);
    const existing = inFlight.get(k);
    if (existing) return existing;
    const p = load(key).finally(() => inFlight.delete(k)); // forget once settled
    inFlight.set(k, p);
    return p;
  };
}
```

**When to use.** Always, implicitly, through your data library. Hand-roll only outside one (scripts, service workers, SDK wrappers).

**Limitations.**
- Deduplication is **not caching**: once the promise settles, the next call fetches again. Caching (staleTime, HTTP cache) is owned by `./03-CACHING-AND-STATE-MANAGEMENT.md`.
- Keys must be canonical. `['orders', {status:'new', page:1}]` and `['orders', {page:1, status:'new'}]` are the same key in TanStack Query (`hashKey` sorts plain-object keys before `JSON.stringify`; verified in `query-core@5.107.1` `src/utils.ts`), but two hand-built URL strings with different parameter order are not.
- **Cancellation with shared requests:** in TanStack Query, a query is cancelled only when **all** observers unmount (and only if the `signal` was consumed). Verified in source: `removeObserver` → `#retryer.cancel({ revert: true })` when `#abortSignalConsumed`; otherwise it lets the fetch finish and caches the result. A hand-written `dedupe` that shares one `AbortSignal` would let one caller cancel everyone; don't pass a caller's signal into a shared promise.
- Mutations (POST/PUT/DELETE) must not be deduplicated blindly. Duplicate-submission prevention and idempotency keys are owned by `./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md`.

### 8.2 Request coalescing and batch fetching

**What.** Different keys requested close together become one call: `load(1)`, `load(2)`, `load(3)` → `GET /items?ids=1,2,3` (or one SQL `WHERE id = ANY($1)`).

**How it works (DataLoader, the reference implementation).** **Docs say** ([graphql/dataloader](https://github.com/graphql/dataloader)):
- "DataLoader will coalesce all individual loads which occur within a single frame of execution", then calls your batch function once.
- The batch function takes an array of keys and returns a Promise of an array of values: "The Array of values must be the same length as the Array of keys", with the same index order. Missing results are `null` or an `Error`.
- Its cache is per-request memoization; it "does not replace Redis, Memcache, or any other shared application-level cache". Create a loader per request.
- `maxBatchSize` caps the batch. `batchScheduleFn` lets you wait longer (for example `setTimeout`) to collect more keys, at the cost of latency.

A minimal client-side batcher with the same idea:

```ts
// Tested: node v24.19.0 — load(1), load(2), load(3), load(2) in one tick → 1 HTTP request;
// a batchLoad that throws synchronously → both callers reject (no hang)
export function createBatcher<K, V>(
  batchLoad: (keys: readonly K[]) => Promise<ReadonlyMap<K, V>>,
  maxBatchSize = 100,
) {
  let queue: { key: K; resolve: (v: V | undefined) => void; reject: (e: unknown) => void }[] = [];
  let scheduled = false;

  const flush = () => {
    scheduled = false;
    const jobs = queue;
    queue = [];
    for (let i = 0; i < jobs.length; i += maxBatchSize) {
      const chunk = jobs.slice(i, i + maxBatchSize);
      const keys = [...new Set(chunk.map((j) => j.key))]; // dedupe inside the batch
      // Promise.resolve().then(...) turns a synchronous throw in batchLoad into a
      // rejection, so every waiting caller is settled instead of hanging forever.
      Promise.resolve()
        .then(() => batchLoad(keys))
        .then(
          (map) => chunk.forEach((j) => j.resolve(map.get(j.key))),
          (err) => chunk.forEach((j) => j.reject(err)),
        );
    }
  };

  return (key: K): Promise<V | undefined> =>
    new Promise((resolve, reject) => {
      queue.push({ key, resolve, reject });
      if (!scheduled) {
        scheduled = true;
        queueMicrotask(flush); // collect everything requested in this tick
      }
    });
}
```

**When to use.**
- **Server side:** resolving N related records (GraphQL resolvers, BFF aggregation). This is the classic N+1 fix. N+1, DataLoader in GraphQL servers and HTTP-level API batching are owned by `./05-BACKEND-AND-DATABASE-OPTIMIZATION.md`.
- **Client side:** many cells or rows each needing one small lookup (avatar, stock badge, carrier status) that the list endpoint doesn't include.

**When not to.**
- When the list endpoint can just include the field. That is better than any batcher.
- When per-item caching matters more than request count. A batch response is one cache entry unless you split it into per-item cache entries (`setQueryData` per id).

**Trade-offs.**
- The batch waits for its slowest item. One failure rejects the whole batch unless the endpoint returns per-item errors.
- URL length limits cap `?ids=` batches; switch to POST, which loses HTTP cacheability.
- Batch size is a tuning knob. Load-test it (`./09-PERFORMANCE-BENCHMARKING.md`).

---

## 9. Data streaming (concept)

**What.** The response body is consumed **as it arrives**, instead of after it is complete. **Docs say** (MDN, Using Fetch): request and response bodies "are actually `ReadableStream` objects… This is good for memory efficiency, because the browser doesn't have to buffer the entire response in memory before the caller retrieves it using a method like `json()`." Read them with `response.body.pipeThrough(new TextDecoderStream())` and `for await`. You then get raw chunks and must parse them yourself.

**Where it fits among the fundamentals:**
- **Streaming SSR** ([§3.5](#35-streaming-ssr)) streams HTML. **Data streaming** streams records (NDJSON, CSV, SSE events, RSC payloads).
- It turns "wait for 50 MB, then parse 50 MB on the main thread" into "render the first rows after the first chunk".
- **Docs say** ([Next.js streaming guide](https://nextjs.org/docs/app/guides/streaming)): Route Handlers can return a `ReadableStream` (for example `FileHandle.readableWebStream()` for a large CSV). The same buffering caveats apply (proxies, compression).

Everything beyond the concept is owned by **[`./06-REALTIME-AND-STREAMING-DATA.md`](./06-REALTIME-AND-STREAMING-DATA.md)**: NDJSON and chunked transfer, streaming JSON parsers, backpressure, SSE/WebSockets, `fetch` + `ReadableStream` code, CSV and binary formats.

---

## 10. Incremental delivery: GraphQL `@defer` and `@stream`

**What.** One GraphQL operation, several response payloads. The client gets the cheap fields first and the expensive ones later, without splitting the query into several round trips.

**How it works.** **Docs say** ([GraphQL RFC: DeferStream](https://rfcs.graphql.org/rfcs/DeferStream/)):
- `@defer(if:, label:)` on a fragment spread or inline fragment "causes the fragment to be omitted in the initial response, and delivered as a subsequent response afterward."
- `@stream(if:, label:, initialCount:)` on a list field sends `initialCount` items first and the rest later.
- The first payload is a normal response with `pending` entries; later payloads carry `incremental`, `completed` and `hasNext`.
- Servers may ignore the directives or batch results, so clients must handle deferred data arriving early or inline.

```graphql
# Illustrative — requires a server with incremental delivery enabled
query OrderPage($id: ID!) {
  order(id: $id) {
    id
    number
    total
    ...TrackingTimeline @defer(label: "tracking")
    lines @stream(initialCount: 20) {
      sku
      qty
    }
  }
}
```

**Current status (as of 2026-12-12):**
- **graphql-js:** **docs say** ([Introducing GraphQL.js v17](https://graphql.org/blog/2026-06-15-introducing-graphql-js-v17/); [graphql-js: Defer and Stream](https://graphql-js.org/docs/defer-stream)):
  - v17 ships "experimental support for incremental delivery with `@defer` and `@stream`".
  - You add `GraphQLDeferDirective`/`GraphQLStreamDirective` to the schema and execute with `experimentalExecuteIncrementally()`. Plain `execute()` stays single-result and rejects schemas containing these directives.
  - `legacyExecuteIncrementally()` keeps the older payload shape from earlier v17 alpha releases, as a migration bridge (this is from the [v17 blog post](https://graphql.org/blog/2026-06-15-introducing-graphql-js-v17/), not the graphql-js docs page).
  - Not allowed on subscriptions. `@stream` only on list fields. Labels must be unique. On mutation and subscription roots, root-field restrictions apply.
  - The transport is up to you: multipart HTTP, SSE or WebSocket.
- **Specification:** **docs say** (graphql-js): "Incremental delivery is pending GraphQL specification work." The v17 post links an open spec draft ([graphql-spec PR #1110](https://github.com/graphql/graphql-spec/pull/1110), not fetched). **Conflict:** the RFC tracker page lists the proposal as "RFC 0 / Strawman", last updated 2025-07-03, which looks stale next to the 2026 v17 post. Treat it as **not yet in the spec, experimental in the reference implementation**.

**When to use.** GraphQL APIs where one field is much slower than the rest (tracking timelines, recommendations, aggregates), and the client and server agree on the payload format.

**When not to.** REST APIs; the equivalent there is separate endpoints with parallel queries ([§6](#6-parallel-vs-sequential-fetching-and-request-waterfalls)) or streaming ([§9](#9-data-streaming-concept)). Also avoid it when your client library and server implement different draft formats. **(unverified)**: client libraries are reported to support several draft formats; check yours.

**Trade-offs.** More complex caching and normalisation on the client (data arrives in pieces), more server concurrency (graphql-js's `enableEarlyExecution` "may increase concurrent work"), and proxies must not buffer the multipart or SSE response.

---

## 11. Partial data fetching

**What.** Fetch only the fields, rows or bytes the screen needs.

| Form | Mechanism | Owner of details |
|---|---|---|
| **Field selection (GraphQL)** | **Docs say** ([graphql.org, Queries](https://graphql.org/learn/queries/)): GraphQL "is about asking for specific fields on objects"; "the result has the same shape as the query"; related data comes back "in one request, instead of making several roundtrips". | Query cost, persisted queries → `./05-BACKEND-AND-DATABASE-OPTIMIZATION.md` |
| **Sparse fieldsets (REST)** | `?fields=id,number,total` or JSON:API `fields[orders]=…`; the server projects columns. | `./05-BACKEND-AND-DATABASE-OPTIMIZATION.md` (with `SELECT` column lists) |
| **List vs detail shapes** | The list endpoint returns a summary DTO; the detail endpoint returns the full record. **Recommendation:** the most effective form of partial fetching for tables. | This doc (pattern); payload sizing → 05 |
| **Row subsets** | Pagination, filters, limits | `./02-PAGINATION-AND-INFINITE-SCROLLING.md` |
| **Byte ranges (HTTP)** | **Docs say** ([MDN, Range requests](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Range_requests)): `Accept-Ranges: bytes` advertises support; `Range: bytes=0-1023` → `206 Partial Content` + `Content-Range`; out of range → `416`; `If-Range` (ETag or Last-Modified) falls back to a full `200` if the resource changed; no range support → `200` with the full body. | Resumable downloads, large files → `./06-REALTIME-AND-STREAMING-DATA.md` |
| **Partial results on error** | GraphQL returns `data` + `errors` together; REST batch endpoints can return per-item status. | Partial-failure UI policy → `./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md` |

**Client-side pattern: show partial data while the rest loads.** TanStack Query's `placeholderData` (for example a row from the list cache shown while the detail loads) and `select` (derive a subset and re-render only when it changes) are owned by `./03-CACHING-AND-STATE-MANAGEMENT.md`.

**Trade-offs.**
- Many shapes per resource fragment the cache: a list item and a detail are different cache entries.
- Field-selection APIs need server-side cost limits.
- Over-trimming leads to follow-up requests, which is a waterfall.

**Recommendation:** design list DTOs from the table's columns, and fetch the detail on demand or prefetch it on row hover.

---

## 12. Client side of search

Server-side search (full-text, trigram, search engines, facets) is owned by `./05-BACKEND-AND-DATABASE-OPTIMIZATION.md`. Filtering or sorting a dataset already in memory is owned by `./04-FRONTEND-RENDERING-OPTIMIZATION.md`. This section covers the network behaviour of a search box.

### 12.1 Debouncing vs throttling

**Docs say** ([MDN, Debounce](https://developer.mozilla.org/en-US/docs/Glossary/Debounce); [MDN, Throttle](https://developer.mozilla.org/en-US/docs/Glossary/Throttle)):
- **Debouncing** discards operations "that occur too close together during a specific interval, and consolidate[s] them into a single invocation". It "waits for invocations to stop for a specific time". It usually fires on the *trailing* edge, sometimes on the leading edge or both.
- **Throttling** ensures that "when invocations happen continuously … the operation is still performed at a certain maximum rate". It usually fires on the *leading* edge, sometimes on the trailing edge or both. The classic use is `scroll`.

| | Debounce | Throttle |
|---|---|---|
| During a continuous burst | Does nothing until it stops | Runs at most once per interval |
| Fires | After the quiet period (trailing) | Immediately (leading) and/or at interval ends (trailing) |
| Search box | ✅ one request per pause in typing | ⚠️ requests during typing; useful only for "live" results with a ceiling |
| Scroll/resize/infinite-scroll trigger | ❌ waits until scrolling stops | ✅ steady updates |
| Autosave of a draft | ✅ (plus `flush()` on blur/unload) | Possible, as a maximum save rate |

```ts
// Tested: node v24.19.0 — debounce: 5 calls 10 ms apart, wait 50 → 1 call with the LAST args;
// cancel() drops the pending call; flush() runs it now.
// throttle(50 ms), 20 calls every 10 ms → e.g. [0, 4, 9, 13, 18, 19] (approximate; timing-dependent,
// other runs give e.g. [0, 4, 8, 12, 17, 19]). What the test asserts: the first call runs
// immediately, about one call per interval, and the last call delivers the last value.
export function debounce<A extends unknown[]>(
  fn: (...args: A) => void,
  waitMs: number,
): ((...args: A) => void) & { cancel(): void; flush(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastArgs: A | undefined;
  const debounced = (...args: A) => {
    lastArgs = args;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      const a = lastArgs!;
      lastArgs = undefined;
      fn(...a);
    }, waitMs);
  };
  debounced.cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    lastArgs = undefined;
  };
  debounced.flush = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    const a = lastArgs!;
    lastArgs = undefined;
    fn(...a);
  };
  return debounced;
}

export function throttle<A extends unknown[]>(
  fn: (...args: A) => void,
  intervalMs: number,
): ((...args: A) => void) & { cancel(): void } {
  let lastRun = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pendingArgs: A | undefined;
  const run = (args: A) => {
    lastRun = Date.now();
    fn(...args);
  };
  const throttled = (...args: A) => {
    const remaining = intervalMs - (Date.now() - lastRun);
    if (remaining <= 0) {
      if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
      run(args);                     // leading edge
    } else {
      pendingArgs = args;            // keep only the latest call
      timer ??= setTimeout(() => {   // trailing edge
        timer = undefined;
        const a = pendingArgs!;
        pendingArgs = undefined;
        run(a);
      }, remaining);
    }
  };
  throttled.cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    pendingArgs = undefined;
  };
  return throttled;
}
```

Common bugs these avoid:
- Creating a new debounced function on every React render, which resets the timer, so it never fires or fires every time. Create it once (`useMemo`/`useRef`) or debounce the *value* (§12.4).
- Calling with the *first* arguments instead of the last.
- No `cancel()` on unmount, so the call fires after unmount.
- A throttle that drops the final value (no trailing edge), so the UI ends one step behind.

**Choosing the delay (recommendation).** Roughly 200–400 ms for search-as-you-type is a common starting point. This is not from a cited source: tune it against your own measurements of keystroke cadence and server latency. Debouncing reduces load; it does **not** fix out-of-order responses. You still need §12.2–12.3.

### 12.2 Cancellation with `AbortController`

**What.** Stop a request whose result is no longer wanted: the term changed, the component unmounted, the user navigated away.

**How.** Pass `signal` to `fetch`. `abort()` rejects the fetch (or the body read) with `AbortError` ([§2](#2-fetch-api-essentials)). One controller can cover several fetches. `AbortSignal.any` combines "superseded" with "timeout".

**What it does and does not do.**
- It frees the browser's connection slot and stops downloading. Already-received bytes are discarded.
- It does **not** guarantee the server stops working: the request may already be executing. **Recommendation:** for expensive server work, also bound it server-side (statement timeouts). That belongs to `./05-BACKEND-AND-DATABASE-OPTIMIZATION.md`.
- **Docs say** ([TanStack Query, query cancellation](https://tanstack.com/query/latest/docs/framework/react/guides/query-cancellation)):
  - TanStack Query passes a `signal` to every `queryFn`. Queries that unmount or become unused are **not** cancelled by default; they are cancelled only "if you consume the `AbortSignal`".
  - A cancelled query "will result in its state being *reverted* to its previous state."
  - `queryClient.cancelQueries({ queryKey })` cancels manually.
  - **Cancellation does not work with `useSuspenseQuery`, `useSuspenseQueries` and `useSuspenseInfiniteQuery`.**

### 12.3 Race conditions and out-of-order responses

**What.** **Docs say** ([react.dev, You Might Not Need an Effect](https://react.dev/learn/you-might-not-need-an-effect)): type "hello" quickly and requests for "h", "he", "hel", "hell", "hello" race; "there is no guarantee about which order the responses will arrive in". If "hell" arrives last, the UI shows the wrong results.

**Three fixes, from weakest to strongest:**

1. **Ignore stale responses** (react.dev's `ignore` flag in the effect cleanup). This is correct, but the stale requests still download.
2. **Abort superseded requests.** Correct, and frees bandwidth. Always pair it with treating `AbortError` as "not an error".
3. **Key the result by its input**, so a response can only ever be stored under the term that produced it. TanStack Query does this by design: the debounced term is part of the `queryKey`, so a late "hell" response is written to `['…', 'hell']` and never shown for "hello".

```tsx
// Illustrative — plain React effect with both guards (ignore + abort)
useEffect(() => {
  if (term.length < 2) return;
  const controller = new AbortController();
  fetchJson<Product[]>(`/v1/products?search=${encodeURIComponent(term)}`, { signal: controller.signal })
    .then(setResults)
    .catch((e: unknown) => {
      if ((e as Error).name !== 'AbortError') setError(e as Error);
    });
  return () => controller.abort(); // cleanup runs before the next term's effect and on unmount
}, [term]);
```

```ts
// Tested: node v24.19.0 — search('hell', 120 ms) then search('hello', 10 ms):
// without abort, 'hell' would land last; with abort, shown === 'hello'.
let current: AbortController | undefined;
async function search(q: string) {
  current?.abort();                         // supersede the previous request
  const c = (current = new AbortController());
  try {
    show(await fetchJson<{ q: string }>(`/s?q=${encodeURIComponent(q)}`, { signal: c.signal }));
  } catch (e) {
    if ((e as Error).name !== 'AbortError') throw e;
  }
}
```

The same race exists for any changing input: filters, pagination, the selected row, tab switches. It is not specific to search.

### 12.4 Search-as-you-type with TanStack Query

**Mechanism:**
1. Debounce the **value** with a hook, not the fetch function.
2. Put the debounced term in the `queryKey`. Each term is its own cache entry, which avoids races ([§12.3](#123-race-conditions-and-out-of-order-responses)) and makes going back to a previous term instant.
3. Pass `signal` to `fetch`. When the key changes, the old query loses its only observer. Because the signal was consumed, TanStack Query aborts it (verified in source: `removeObserver` cancels when `#abortSignalConsumed`; docs: the Query cancellation guide).
4. Gate short terms with `skipToken` ([§7.1](#71-conditional-fetching-enabled-and-skiptoken)).
5. Keep the previous results on screen while the next term loads with `placeholderData: keepPreviousData`, which avoids flicker.
6. Use a `staleTime` long enough that retyping a recent term doesn't refetch immediately.

```tsx
// Tested: tsc 5.9.3 --noEmit against @tanstack/react-query 5.107.1 + @types/react 18 (type-check only)
import { useEffect, useState } from 'react';
import { keepPreviousData, skipToken, useQuery } from '@tanstack/react-query';

export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id); // each keystroke resets the timer
  }, [value, delayMs]);
  return debounced;
}

type Product = { id: string; title: string; sku: string };

export function useProductSearch(input: string) {
  const term = useDebouncedValue(input.trim(), 300);
  return useQuery({
    queryKey: ['products', 'search', term],            // term in the key → no out-of-order bugs
    queryFn:
      term.length >= 2
        ? ({ signal }) =>                               // consuming signal → superseded terms are aborted
            getJson<Product[]>(`/v1/products?search=${encodeURIComponent(term)}&limit=20`, signal)
        : skipToken,                                    // no request for '' or 1 character
    // keep old results visible while typing, but NOT once the term is too short
    placeholderData: term.length >= 2 ? keepPreviousData : undefined,
    staleTime: 30_000,
  });
}
```

In the UI, use `isFetching` for the inline "searching…" indicator, `isPlaceholderData` to dim stale results, and `isLoading` (not `isPending`) for the first-load spinner.

**Why `placeholderData` is conditional.** `query-core@5.107.1` (`src/queryObserver.ts`, result creation) applies `placeholderData` whenever the query is `pending` with no data. It does not check `enabled` or `skipToken`. With an unconditional `keepPreviousData`, going from "hello" back to "h" keeps showing the "hello" results (`status: 'success'`, `isPlaceholderData: true`) even though no search is running. With the conditional above, a too-short term has no placeholder: the query is `pending` with `fetchStatus: 'idle'`, so render the empty or hint state ("type at least 2 characters") on `term.length < 2`, not on `isPending` ([§7.1](#71-conditional-fetching-enabled-and-skiptoken)).

**URL state.** **Recommendation:** for a search *page* (not an autocomplete dropdown), mirror the *debounced* term into the URL (`?q=`) so results can be shared and survive reload. URL state is owned by `./03-CACHING-AND-STATE-MANAGEMENT.md`.

**Alternative: `useDeferredValue`.** React's `useDeferredValue` defers *rendering* of the results for a fast-changing value. It does not reduce the number of requests. Its mechanics are owned by `./04-FRONTEND-RENDERING-OPTIMIZATION.md`.

### 12.5 Autocomplete specifics

Autocomplete is search-as-you-type with tighter constraints: a small result set, a dropdown and keyboard navigation.

| Concern | Technique | Note |
|---|---|---|
| Request volume | Debounce + minimum length + `limit` (e.g. 10) | Server cost scales with keystrokes × users |
| Latency | Prefix-friendly server index; `preconnect` to the API origin; short payload (id + label only) | Server indexing → 05 |
| Stale or racing results | Key by term (TanStack) or abort + ignore | §12.3 |
| Repeated terms | Per-term cache (`staleTime`), so backspacing over "hello" → "hell" is instant | 03 owns cache sizing |
| Small static option sets | Fetch once, filter on the client | In-memory filtering → 04 |
| Selection | Fetch the detail on selection (on demand), or prefetch on keyboard highlight | §4.3, §5.3 |
| Errors | Keep the last good list, show an inline error; don't throw to the page error boundary | Policy → 10 |
| Rate limits | Debounce helps; handle 429 + `Retry-After` | Policy → 10 |

**(unverified)** Some autocomplete guides recommend not firing requests while an IME composition is in progress (`compositionstart`/`compositionend`), which matters for Arabic and CJK input. This was not checked against an official source for this document; verify before relying on it.

---

## 13. Which fetch pattern for which situation

Each row cites the section that explains it. "First choice" is a **recommendation** based on the cited mechanisms, not a measured result.

| Situation | First choice | Why | Avoid |
|---|---|---|---|
| Screen needs 3 independent resources | Parallel: several `useQuery` / `useQueries` / `Promise.all` | Total ≈ slowest, not sum (§6) | Sequential `await`s; fetch in nested children |
| Same, with Suspense | `useSuspenseQueries` or route-level prefetch | Several `useSuspenseQuery` in one component run serially (§6.3) | Multiple `useSuspenseQuery` in one component |
| Widgets that may fail independently | `Promise.allSettled` / separate queries + per-widget error UI | One failure must not blank the page (§6.2) | `Promise.all` for optional widgets |
| B needs A's result | Dependent query (`skipToken`/`enabled`); better, flatten the API | A real dependency is a waterfall (§7.2) | Hiding the dependency in a child component |
| Next page / detail is likely | Prefetch on intent (hover/focus) with a `staleTime` | Moves the round trip into think time (§5.3) | Prefetching every row of a long list |
| First data of a CSR route | Start in the router loader (`query()`), read with `useQuery` | Removes the "mount → effect → fetch" delay (§3.1, §5.3) | `useEffect` fetch in a deep child |
| Public page, SEO, changes rarely | SSG / ISR (`revalidate`, tags) | CDN TTFB, data cost ≈ 0 (§3.3–3.4) | SSR per request |
| Page with fast + slow data | Streaming SSR / PPR, one `<Suspense>` per slow region | Shell paints at once (§3.5–3.6) | Blocking SSR; one boundary around everything |
| Many components need the same record | Rely on deduplication (same query key) | One request in flight (§8.1) | Hand-rolled per-component fetches |
| Many cells each need one small lookup | Include it in the list DTO; else a batch endpoint + batcher | One request instead of N (§8.2) | N individual requests |
| Search box | Debounced value + term in query key + `signal` + `skipToken` + `keepPreviousData` | Fewer requests, no races, no flicker (§12.4) | Fetch on every keystroke; ignoring `AbortError` handling |
| Scroll-driven loading | Throttle (or `IntersectionObserver`) the trigger | Steady rate during scroll (§12.1) | Debounce (waits until scrolling stops) |
| Expensive report/export | On demand (button) + long timeout + cancel | User intent, bounded cost (§4.3, §2) | Auto-fetch on mount |
| One field much slower (GraphQL) | `@defer` (experimental) or split the query into parallel ones | First paint not blocked (§10) | Blocking the whole operation |
| Very large response | Stream it, or paginate | Bounded memory, early first rows (§9 → 06, 02) | `await res.json()` on 50 MB |
| Third-party / API on another origin | `preconnect` to it early | Saves DNS + TCP + TLS (§1, §5.1) | Preconnecting many origins |

---

## 14. Related documents

- [`./02-PAGINATION-AND-INFINITE-SCROLLING.md`](./02-PAGINATION-AND-INFINITE-SCROLLING.md): offset, cursor, keyset, infinite queries, total counts.
- [`./03-CACHING-AND-STATE-MANAGEMENT.md`](./03-CACHING-AND-STATE-MANAGEMENT.md): `staleTime`/`gcTime`, invalidation, HTTP cache, CDN, URL state, `placeholderData`/`select`, mutations.
- [`./04-FRONTEND-RENDERING-OPTIMIZATION.md`](./04-FRONTEND-RENDERING-OPTIMIZATION.md): virtualization, `lazy`/code splitting, Suspense and `useDeferredValue`/`useTransition` mechanics, Web Workers, JSON parse cost, loading/skeleton UI mechanics.
- [`./05-BACKEND-AND-DATABASE-OPTIMIZATION.md`](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md): N+1 and DataLoader on the server, BFF, API batching, sparse fieldsets, compression, HTTP/2/3, server-side search, query timeouts.
- [`./06-REALTIME-AND-STREAMING-DATA.md`](./06-REALTIME-AND-STREAMING-DATA.md): streaming bodies, NDJSON, SSE, WebSockets, backpressure, large files.
- [`./08-PRODUCTION-ARCHITECTURE.md`](./08-PRODUCTION-ARCHITECTURE.md): how these patterns fit SATURN and the reference e-commerce admin.
- [`./09-PERFORMANCE-BENCHMARKING.md`](./09-PERFORMANCE-BENCHMARKING.md): measuring TTFB, waterfalls, Web Vitals.
- [`./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md`](./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md): retries, backoff, timeouts policy, idempotency, partial-failure and error-state policy.
- [`./RESEARCH_PLAN.md`](./RESEARCH_PLAN.md): topic ownership and glossary.

---

## 15. Sources

Only pages that were fetched while writing this document. Access date for all: 2026-12-12.

### Tier 1: official documentation and specifications

**React**
- https://react.dev/reference/react-dom/server/renderToPipeableStream
- https://react.dev/reference/react-dom/server/renderToReadableStream
- https://react.dev/reference/react/Suspense
- https://react.dev/reference/react/use
- https://react.dev/reference/react-dom/preload
- https://react.dev/learn/you-might-not-need-an-effect
- https://react.dev/blog/2024/12/05/react-19
- https://react.dev/blog/2024/04/25/react-19-upgrade-guide
- https://react.dev/blog/2022/03/29/react-v18
- https://react.dev/versions

**TanStack Query**
- https://tanstack.com/query/latest/docs/framework/react/guides/request-waterfalls
- https://tanstack.com/query/latest/docs/framework/react/guides/prefetching
- https://tanstack.com/query/latest/docs/framework/react/guides/query-cancellation
- https://tanstack.com/query/latest/docs/framework/react/guides/disabling-queries
- https://tanstack.com/query/latest/docs/framework/react/guides/parallel-queries
- https://tanstack.com/query/latest/docs/framework/react/guides/dependent-queries
- https://tanstack.com/query/latest/docs/framework/react/guides/important-defaults
- https://tanstack.com/query/latest/docs/framework/react/guides/caching
- https://tanstack.com/query/latest/docs/framework/react/reference/useQueries
- https://tanstack.com/query/latest/docs/reference/QueryClient
- Source code (installed package): `@tanstack/query-core@5.107.1` `src/query.ts` (`fetch()` in-flight reuse; `removeObserver()` cancellation), `src/utils.ts` (`hashKey`) and `src/queryObserver.ts` (`placeholderData` applied whenever the query is pending without data), and published type definitions of `@tanstack/query-core` 5.101.0 / 5.102.0 / 5.104.0 (downloaded with `npm pack`) for the `query()` introduction version.

**Next.js**
- https://nextjs.org/blog
- https://nextjs.org/blog/next-16
- https://nextjs.org/blog/next-15
- https://nextjs.org/docs/app/guides/incremental-static-regeneration
- https://nextjs.org/docs/app/getting-started/caching
- https://nextjs.org/docs/app/guides/caching-without-cache-components
- https://nextjs.org/docs/app/getting-started/fetching-data
- https://nextjs.org/docs/app/api-reference/file-conventions/loading
- https://nextjs.org/docs/app/guides/streaming
- https://nextjs.org/docs/app/api-reference/components/link

**MDN (web platform)**
- https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch
- https://developer.mozilla.org/en-US/docs/Web/API/Response/bodyUsed
- https://developer.mozilla.org/en-US/docs/Web/API/AbortController
- https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/timeout_static
- https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/any_static
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/rel/preload
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/rel/preconnect
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/rel/modulepreload
- https://developer.mozilla.org/en-US/docs/Web/Performance/Guides/Speculative_loading
- https://developer.mozilla.org/en-US/docs/Web/Performance/Guides/Lazy_loading
- https://developer.mozilla.org/en-US/docs/Web/Performance/Guides/How_browsers_work
- https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Range_requests
- https://developer.mozilla.org/en-US/docs/Glossary/Debounce
- https://developer.mozilla.org/en-US/docs/Glossary/Throttle

**web.dev**
- https://web.dev/articles/rendering-on-the-web
- https://web.dev/articles/optimize-ttfb
- https://web.dev/articles/fetch-priority

**Node.js**
- https://nodejs.org/api/globals.html
- https://nodejs.org/en/about/previous-releases

**GraphQL**
- https://graphql.org/learn/queries/
- https://graphql.org/blog/2026-06-15-introducing-graphql-js-v17/
- https://graphql-js.org/docs/defer-stream
- https://rfcs.graphql.org/rfcs/DeferStream/

**Package registry (version checks)**
- `npm view` for `react`, `next`, `@tanstack/react-query`, `@tanstack/query-core` (including the `time` field), `graphql`.

### Tier 2: engineering and maintainer docs
- https://github.com/graphql/dataloader (README, maintained under the GraphQL Foundation; used for batching semantics)

### Tier 3: community
- None.

---

## 16. Open questions / unverified

1. **IME composition and search requests (unverified).** The advice to suppress requests during `compositionstart`…`compositionend` (relevant to Arabic input in SATURN) was not checked against an official source.
2. **GraphQL incremental delivery client formats (unverified).** Claims that client libraries support several draft payload formats came from search-result snippets, not fetched pages. Check your client's docs.
3. **GraphQL spec status conflict.** rfcs.graphql.org lists DeferStream as "RFC 0 / Strawman" (last updated 2025-07-03), while graphql.org's June 2026 post links an open spec draft PR (#1110, not fetched). Both agree it is not in the released specification.
4. **TanStack Query in-flight deduplication** is verified in the 5.107.1 source, not in the guides. If the docs later describe it differently, the docs win.
5. **TanStack `query()` introduction version (5.102.0)** was derived from published type definitions; no changelog entry was read.
6. **ISR with Cache Components.** The dedicated guide (`/docs/app/guides/incremental-static-regeneration-cache-components`) was not fetched; §3.4 relies on the summary in the Caching page.
7. **Vite `modulepreload`.** Whether SATURN's Vite 6 build already injects `modulepreload` for route chunks, and whether that removes the need for manual hints (§5.2), was not verified.
8. **`preload as="fetch"` reuse.** Exact matching rules (URL, mode, credentials) for a later `fetch()` to reuse a preloaded response were stated as a recommendation to verify in DevTools, not from a spec section.
9. **React 19 sibling pre-warming and TanStack Suspense queries.** §6.3's recommendation to hoist suspenseful queries in React 19 is engineering judgement based on the upgrade guide's description, not on a TanStack doc about React 19.
10. **Debounce delay of 200–400 ms** is a starting point, not a sourced figure.
