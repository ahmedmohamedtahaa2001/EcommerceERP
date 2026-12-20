# 03 — Caching and State Management

**Scope.** This document covers where data can be kept between a request and the next one, and how a React app decides which state lives where. Part A (caching) goes layer by layer: the browser HTTP cache, in-memory caches, Web Storage, IndexedDB used as a cache, Service Workers and the Cache API, CDNs, reverse proxies and API gateways, in-process caches, Redis and the database's own cache. It then covers the HTTP rules that drive all of them (`Cache-Control`, ETag/Last-Modified, conditional requests, `304`, `Vary`, `stale-while-revalidate`), TTL choice, invalidation, warming, partitioning, stampede prevention and consistency. Part B (state) separates server, client, URL, persistent and derived state, and goes through TanStack Query in depth, then SWR, RTK Query, Apollo Client, Relay, Zustand, Redux Toolkit and React Context, and ends with cross-tab synchronisation. Pagination, request deduplication and prefetching, rendering, database tuning, real-time push and retry policy each have their own document (see [Related documents](#24-related-documents)).

**Last verified:** 2026-12-12

**Versions covered**

| Technology | Version checked on 2026-12-12 | How it was checked |
|---|---|---|
| TanStack Query | v5; npm `latest` = 5.108.7. Examples type-checked against **5.107.1**, the version SATURN's lockfile resolves | `npm view`, SATURN `node_modules/.pnpm` |
| `@tanstack/react-query-persist-client`, `@tanstack/query-async-storage-persister`, `@tanstack/query-broadcast-client-experimental` | 5.107.1 (pinned to match) | `npm ls` in the scratch project |
| SWR | 2.5.1 | `npm view swr version` |
| Redux Toolkit / React-Redux | 2.16.0 / 9.3.1 | `npm view` |
| Apollo Client | 4.3.11 (docs are for 4.x; the configuration page marks options "Requires ≥ 4.3") | `npm view`, apollographql.com |
| Relay (`react-relay`, `relay-runtime`) | 21.0.1 | `npm view` |
| Zustand | 5.1.0 | `npm view` |
| React in SATURN | 18.3.1 (React 19 is current; nothing in this document needs React 19) | SATURN `apps/web` |
| ioredis | 6.1.1 is `latest`; SATURN uses **5.11.1**. The Redis helpers below were run against both | `npm view`, SATURN `node_modules/.pnpm` |
| Fastify | 5.12.9 in the scratch project; SATURN resolves 5.12.8 | `npm ls`, SATURN `node_modules/.pnpm` |
| Redis server docs | redis.io "latest" (mentions features up to Redis 8.12) | redis.io |

**How to read this document.** **Docs say** marks a statement taken from an official page that was fetched; the page is linked next to it. Text inside quotation marks is copied verbatim. **Recommendation** marks engineering judgement. Code blocks are labelled `// Illustrative` (not run) or `// Tested: …` (run or type-checked, and how). Terms follow [RESEARCH_PLAN §4](./RESEARCH_PLAN.md#4-shared-terminology-all-documents-use-these-meanings).

> **SATURN context.** SATURN's console is a Vite + React 18.3.1 SPA using TanStack Query 5.107.1 and React Router 7. Its `QueryClient` sets `staleTime: 30_000`, `refetchOnWindowFocus: false` and a retry rule that never retries 4xx (`apps/web/src/app/providers.tsx`). The Fastify API sends `cache-control: no-store` on every `/v1/` response unless a route sets its own header (`apps/api/src/app.ts`), serves hashed `/assets/*` with `public, max-age=31536000, immutable` and the HTML shell with `no-cache` (`apps/api/src/web-console.ts`). Redis (ioredis) is used for sessions, rate limiting and stock locks, not as a read cache. §22 maps this document onto those choices; the full architecture mapping belongs to [08](./08-PRODUCTION-ARCHITECTURE.md).

---

## Table of contents

**Part A — Caching**

1. [The cache hierarchy](#1-the-cache-hierarchy)
2. [HTTP caching rules](#2-http-caching-rules)
3. [Browser-side caches](#3-browser-side-caches)
4. [Edge and intermediary caches: CDN, reverse proxy, API gateway](#4-edge-and-intermediary-caches-cdn-reverse-proxy-api-gateway)
5. [Server-side caches: in-process, Redis, database](#5-server-side-caches-in-process-redis-database)
6. [Choosing a TTL](#6-choosing-a-ttl)
7. [Invalidation strategies](#7-invalidation-strategies)
8. [Cache warming](#8-cache-warming)
9. [Cache partitioning](#9-cache-partitioning)
10. [Cache stampede prevention](#10-cache-stampede-prevention)
11. [Consistency: stale reads and read-your-writes](#11-consistency-stale-reads-and-read-your-writes)

**Part B — State management**

12. [Kinds of state and where each belongs](#12-kinds-of-state-and-where-each-belongs)
13. [TanStack Query in depth](#13-tanstack-query-in-depth)
14. [SWR](#14-swr)
15. [RTK Query](#15-rtk-query)
16. [Apollo Client](#16-apollo-client)
17. [Relay](#17-relay)
18. [Server-state libraries compared](#18-server-state-libraries-compared)
19. [Client state: useState, Context, Zustand, Redux Toolkit](#19-client-state-usestate-context-zustand-redux-toolkit)
20. [Cross-tab and cross-device synchronisation](#20-cross-tab-and-cross-device-synchronisation)
21. [Quick reference](#21-quick-reference)
22. [SATURN notes](#22-saturn-notes)
23. [Code that was executed](#23-code-that-was-executed)
24. [Related documents](#24-related-documents)
25. [Sources](#25-sources)
26. [Open questions / unverified](#26-open-questions--unverified)

---

# Part A — Caching

## 1. The cache hierarchy

### What

A cache keeps a copy of data closer to where it is needed so the next read is cheaper. In a web app the same order list can be cached in up to eight places between the screen and the database. Each layer has a different owner, scope (one tab, one user, all users), lifetime and invalidation tool.

### How it works

```mermaid
flowchart LR
  UI[React component] --> MEM["In-memory data cache<br/>TanStack Query / SWR / Apollo<br/>(one tab)"]
  MEM -->|fetch| SW["Service Worker<br/>Cache API<br/>(one origin, all tabs)"]
  SW --> HTTP["Browser HTTP cache<br/>private, partitioned by top-level site"]
  HTTP --> CDN["CDN edge<br/>shared, many users"]
  CDN --> GW["Reverse proxy / API gateway<br/>shared"]
  GW --> APP["App server<br/>in-process LRU<br/>(one process)"]
  APP --> REDIS["Redis<br/>shared by all app servers"]
  REDIS -. miss .-> DB[("PostgreSQL<br/>shared_buffers + OS page cache<br/>materialized views")]
  APP -. miss .-> DB
  MEM -. save .-> IDB[("IndexedDB / localStorage<br/>persisted copy of the memory cache")]
  IDB -. restore on start .-> MEM
```

Each arrow is a possible miss. A request is answered by the first layer that holds a usable copy; the HTTP layers decide "usable" from `Cache-Control` and validators (§2), the app layers from their own TTL and invalidation rules (§5–§7).

| Layer | Who controls it | Scope | Typical lifetime | Invalidate by | Section |
|---|---|---|---|---|---|
| Data-library memory cache | Frontend code | One tab (one `QueryClient`) | Seconds–minutes (`staleTime`, `gcTime`) | `invalidateQueries`, `setQueryData`, refetch triggers | §13 |
| IndexedDB / localStorage persister | Frontend code | Origin (all tabs), survives reloads | Hours–days (`maxAge`) | `buster`, `removeClient()` | §3.4 |
| Service Worker + Cache API | Frontend code | Origin, survives reloads | Until deleted | Code: `caches.delete`, cache versioning | §3.5 |
| Browser HTTP cache | Server headers | One user's browser, partitioned by site | `max-age` / heuristic | Change the URL; `no-cache`; `Clear-Site-Data` | §2, §3.1 |
| CDN | Headers + CDN config | All users at an edge | `s-maxage`, CDN TTL | Purge by URL / tag / surrogate key | §4 |
| Reverse proxy / gateway | Proxy config + headers | All users | Proxy TTL | Purge, key versioning | §4 |
| In-process cache | Backend code | One process | Seconds–minutes | Delete, TTL, restart | §5.1 |
| Redis | Backend code | All app servers | TTL | `DEL`, key versioning, events | §5.2–§5.5 |
| Database buffer cache / mat views | DBA / migrations | Database | Managed by the DB / `REFRESH` | Automatic / `REFRESH MATERIALIZED VIEW` | §5.6, [05](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md) |

### When to use / when not to

**Recommendation.** Add layers from the inside out and only with a measured reason: first make the query fast ([05](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md)), then let the client library avoid repeat requests (§13), then add HTTP validators so unchanged data costs a `304` (§2.5). Add Redis when many requests ask for the same expensive result. Add a CDN for public or per-site data that many users share. Do not cache per-user business data in shared layers unless the cache key includes the user or tenant (§9).

### Trade-offs

Every layer adds a place where data can be stale and a place that must be invalidated. Two layers with independent TTLs can serve data up to the sum of both TTLs old (a CDN copy cached 60 s that was itself read from a Redis entry 60 s old). Measure hit ratio per layer ([09](./09-PERFORMANCE-BENCHMARKING.md)); a layer with a low hit ratio is mostly cost.

---

## 2. HTTP caching rules

HTTP caching is defined by RFC 9111 ("HTTP Caching"), with validators and conditional requests in RFC 9110 ("HTTP Semantics"), and the `stale-*` extensions in RFC 5861. Browsers, CDNs, reverse proxies and Service Workers that respect headers all follow these rules, so getting the headers right fixes several layers at once.

### 2.1 Private and shared caches

**Docs say** ([RFC 9111 §1](https://www.rfc-editor.org/rfc/rfc9111.html)): "A "shared cache" is a cache that stores responses for reuse by more than one user; shared caches are usually (but not always) deployed as a part of an intermediary. A "private cache", in contrast, is dedicated to a single user; often, they are deployed as a component of a user agent."

MDN splits shared caches further into **proxy caches** (not managed by you) and **managed caches**: "Examples include reverse proxies, CDNs, and service workers in combination with the Cache API" ([MDN, HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching)). MDN also notes that with HTTPS, proxies in the path "can only tunnel a response and can't behave as a cache, in many cases."

**Authenticated requests.** A shared cache must not reuse a response to a request that carried `Authorization` unless the response has `must-revalidate`, `public` or `s-maxage` ([RFC 9111 §3.5](https://www.rfc-editor.org/rfc/rfc9111.html)). Cookies get no such protection: MDN warns that "the presence of a cookie does not always indicate that it is private, and thus a cookie alone does not make the response private." Mark personalised responses `private`.

### 2.2 Freshness, age and heuristic caching

**How it works.** A stored response is **fresh** while its age is below its freshness lifetime, and **stale** after. Fresh responses are reused without contacting the origin. Stale ones must be revalidated (§2.5) unless a directive allows serving them stale (§2.7).

- `max-age=N`: "the response is to be considered stale after its age is greater than the specified number of seconds" ([RFC 9111 §5.2.2.1](https://www.rfc-editor.org/rfc/rfc9111.html)). MDN stresses that it counts from generation at the origin, not receipt: "max-age is not the elapsed time since the response was received; it is the elapsed time since the response was generated on the origin server" ([MDN, Cache-Control](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cache-Control)). A shared cache reports time already spent in it with the `Age` header.
- `Expires` is the HTTP/1.0 absolute-date form. "If both Expires and Cache-Control: max-age are available, max-age is defined to be preferred" ([MDN, HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching)).
- **Heuristic freshness.** With no explicit lifetime, a cache may still reuse some responses. For responses with `Last-Modified`, "caches are encouraged to use a heuristic expiration value that is no more than some fraction of the interval since that time. A typical setting of this fraction might be 10%" ([RFC 9111 §4.2.2](https://www.rfc-editor.org/rfc/rfc9111.html)). MDN's conclusion: "basically all responses should explicitly specify a Cache-Control header."

**Recommendation.** Never rely on heuristics for API data. An API that sends `Last-Modified` and no `Cache-Control` can be reused by the browser for a while without asking. Always send an explicit `Cache-Control`.

### 2.3 Cache-Control directives

Response directives (what the server tells caches). Quotes are from RFC 9111 §5.2.2 unless another source is linked.

| Directive | Meaning | Use it for | Pitfall |
|---|---|---|---|
| `max-age=N` | Fresh for N seconds (all caches) | Anything that may be reused unchanged for a while | Counts from origin generation; `Age` is subtracted |
| `s-maxage=N` | "for a shared cache, the maximum age specified by this directive overrides the maximum age specified by either the max-age directive or the Expires header field"; private caches ignore it; implies `proxy-revalidate` for shared caches | Longer CDN lifetime than browser lifetime | Also lets a shared cache reuse a response to an `Authorization` request (§2.1) |
| `no-cache` | "the response MUST NOT be used to satisfy any other request without forwarding it for validation and receiving a successful response" | Data that must be current but is worth a `304` | Does **not** mean "don't store" |
| `no-store` | "a cache MUST NOT store any part of either the immediate request or the response" | Secrets, one-time tokens, regulated data | "not a reliable or sufficient mechanism for ensuring privacy"; costs revalidation savings (§2.4) |
| `private` | "a shared cache MUST NOT store the response (i.e., the response is intended for a single user)" | Anything personalised | "only controls where the response can be stored; it cannot ensure the privacy of the message content" |
| `public` | Marks the response storable "even if it would otherwise be prohibited", e.g. reuse for an `Authorization` request | Public assets served behind auth headers | MDN: "should only be used if there is a need to store the response when the Authorization header is set" |
| `must-revalidate` | Once stale, must not be reused without successful validation; a disconnected cache "MUST generate an error response rather than reuse the stale response" | Data where a stale answer is worse than an error | Disables `stale-while-revalidate`/`stale-if-error` serving |
| `proxy-revalidate` | Like `must-revalidate`, shared caches only | Rare | — |
| `immutable` | "the origin server will not update the representation of that resource during the freshness lifetime of the response"; clients "SHOULD NOT issue a conditional request during the response's freshness lifetime (e.g., upon a reload)" ([RFC 8246](https://www.rfc-editor.org/rfc/rfc8246.html)) | Content-hashed file names | Only safe if the URL changes when content changes |
| `stale-while-revalidate=N` | "caches MAY serve the response in which it appears after it becomes stale, up to the indicated number of seconds" while revalidating in the background ([RFC 5861 §3](https://www.rfc-editor.org/rfc/rfc5861.html)) | Hide revalidation latency | Window too small or traffic too sparse → requests block (§2.7) |
| `stale-if-error=N` | A stale response "MAY be used to satisfy the request" when an error is encountered, where error means a 500, 502, 503 or 504 ([RFC 5861 §4](https://www.rfc-editor.org/rfc/rfc5861.html)) | Availability during origin failures | Mostly a CDN/proxy feature; MDN says the *request* directive "is not supported by any browser" |
| `no-transform` | Intermediaries must not transform the content | Images/data that proxies must not recompress | — |

Request directives worth knowing: browsers send `Cache-Control: max-age=0` plus validators on a normal reload and `no-cache` on a force reload; `fetch(url, { cache: 'no-cache' })` reproduces a normal reload and `{ cache: 'reload' }` a force reload ([MDN, HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching)).

### 2.4 `no-cache` versus `no-store`

**Docs say** ([MDN, HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching)):
- "The no-cache directive does not prevent the storing of responses but instead prevents the reuse of responses without revalidation."
- "The no-store directive prevents a response from being stored, but does not delete any already-stored response for the same URL." By contrast `no-cache` forces validation before any stored response is reused.
- "it's not recommended to grant no-store liberally, because you lose many advantages that HTTP and browsers have, including the browser's back/forward cache. Therefore, to get the advantages of the full feature set of the web platform, prefer the use of no-cache in combination with private."
- The "kitchen-sink" header `no-store, no-cache, max-age=0, must-revalidate, proxy-revalidate` exists to work around outdated proxies; MDN recommends `no-cache` (plus `private` if shared caches are a concern) instead.

**Recommendation.** For authenticated JSON:
- `Cache-Control: private, no-cache` **plus an ETag** when the response is large, read often and usually unchanged (reference lists, a settings document, a product catalogue page). The browser keeps one copy per user and revalidates every time; an unchanged result costs a `304` with an empty body (§2.5).
- `Cache-Control: no-store` for responses that must never touch disk: login/token responses, exports with personal data, anything regulated. SATURN does this for every `/v1/` route by default (§22).

### 2.5 Validators and conditional requests: ETag, Last-Modified, 304

**What.** A validator lets a cache ask "is my copy still current?" instead of downloading the body again.

**How it works.**
1. The server sends a validator with the `200`: `ETag: "33a64df5"` (an opaque tag) and/or `Last-Modified: <date>`.
2. When the stored copy is stale (or `no-cache` forces it), the cache sends `If-None-Match: "33a64df5"` and/or `If-Modified-Since: <date>`.
3. If the representation is unchanged the server answers **`304 Not Modified`** with no body; otherwise a normal `200`.

**Docs say** ([RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html)):
- "An entity tag is an opaque validator for differentiating between multiple representations of the same resource" (§8.8.3). A weak tag is prefixed `W/`.
- For `If-None-Match`, "A recipient MUST use the weak comparison function when comparing entity tags" (§13.1.2): `W/"1"` matches `"1"`.
- When the condition is false the server "MUST respond with either a) the 304 (Not Modified) status code if the request method is GET or HEAD or b) the 412 (Precondition Failed) status code for all other request methods" (§13.1.2).
- "A recipient MUST ignore If-Modified-Since if the request contains an If-None-Match header field" (§13.1.3).
- "The server generating a 304 response MUST generate any of the following header fields that would have been sent in a 200 (OK) response to the same request": Content-Location, Date, ETag and Vary, plus Cache-Control and Expires (§15.4.5).
- Strong vs weak: a strong validator changes whenever the content of a `200` would change; weak validators "are easy to generate but are far less useful for comparisons" (§8.8.1). MDN adds that weak ETags prevent caching of byte-range requests ([MDN, ETag](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/ETag)).

MDN notes that RFC 9110 prefers sending both `ETag` and `Last-Modified` for a `200`, and that `If-None-Match` takes precedence during revalidation ([MDN, HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching)). `ETag` with `If-Match` also prevents lost updates on writes ("mid-air collisions", [MDN, ETag](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/ETag)); write-conflict policy is owned by [10](./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md).

**Example: conditional GET in Fastify.**

```ts
// Tested: node 24.19.0 + fastify 5.12.9 via app.inject(): 200 → 304 (empty body, same ETag/Cache-Control) → 200 after the data changed;
// weak-vs-strong and list forms of If-None-Match match; '*' matches. Type-checked with tsc 5.9.3 (strict).
import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';

export function weakEtag(body: string): string {
  return `W/"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`;
}

const opaque = (tag: string) => tag.trim().replace(/^W\//, '');

/** True if If-None-Match matches `etag` (weak comparison, RFC 9110 §13.1.2): the client's copy is current. */
export function ifNoneMatchHits(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === '*') return true; // a current representation exists
  return header.split(',').some((t) => opaque(t) === opaque(etag));
}

export function sendJsonConditional(req: FastifyRequest, reply: FastifyReply, data: unknown, cacheControl: string) {
  const body = JSON.stringify(data);
  const etag = weakEtag(body);
  // A 304 must carry the same ETag / Cache-Control / Vary a 200 would (RFC 9110 §15.4.5).
  reply.header('etag', etag).header('cache-control', cacheControl).header('vary', 'Authorization, Accept-Encoding');
  if (ifNoneMatchHits(req.headers['if-none-match'], etag)) return reply.code(304).send();
  return reply.type('application/json; charset=utf-8').send(body);
}

// usage: app.get('/v1/categories', (req, reply) => sendJsonConditional(req, reply, rows, 'private, no-cache'));
```

**When to use.** Large, frequently re-read, usually unchanged responses. Pair with `private, no-cache` for per-user data or with `max-age`/`s-maxage` for shared data.

**When not to.** Small responses (the request round trip dominates), or data that changes on nearly every read.

**Trade-offs and limitations.**
- Hashing the serialised body saves **bandwidth and client parse time only**; the server still ran the query and built the JSON. **Recommendation:** for real server savings derive the ETag *before* loading the body, from a cheap version source (for example a per-tenant `updated_at` maximum plus a row count, or a version counter bumped on writes), and only load the body when it differs.
- The `Vary` value above is defensive: `private` already keeps the response out of shared caches; `Authorization` in `Vary` keeps two accounts in one browser profile apart.
- Fastify has a plugin, `@fastify/etag` (6.2.2), that "can optionally send a 304 status code when an ETag matches the if-none-match header" ([fastify-etag README](https://github.com/fastify/fastify-etag)); it hashes the payload with `sha1` by default and makes strong tags unless `weak: true`.
- Cross-origin `fetch` cannot read `ETag` from JavaScript unless the server lists it in `Access-Control-Expose-Headers` (this matters only if you implement validation by hand; the browser's HTTP cache handles it either way) **(unverified here; check the CORS rules for your setup)**.

### 2.6 `Vary` and the cache key

**Docs say.** The cache key "is composed from, at a minimum, the request method and target URI"; caches add request headers named in `Vary` to it ([RFC 9111 §2, §4.1](https://www.rfc-editor.org/rfc/rfc9111.html)). MDN: "The same Vary header value should be used on all responses for a given URL, including 304 Not Modified responses", and `Vary: *` "Implies that the response is uncacheable" ([MDN, Vary](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Vary)).

Guidance from [MDN, HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching):
- `Vary: Accept-Language` when the body depends on language (SATURN's EN/AR UI would need this if the server localised responses).
- Avoid `Vary: User-Agent`: it "generally has a very large number of variations, which drastically reduces the chance that the cache will be reused."
- "For applications that employ cookies to prevent others from reusing cached personalized content, you should specify Cache-Control: private instead of specifying a cookie for Vary."
- `Vary: Accept-Encoding` is needed when you serve compressed variants (SATURN's static handler sets it on `/assets/*`).

### 2.7 `stale-while-revalidate` and `stale-if-error`

**What.** Two RFC 5861 extensions that let a cache answer with a stale copy instead of waiting: during background revalidation (`stale-while-revalidate`) or when the origin fails (`stale-if-error`).

**How it works.** `Cache-Control: max-age=600, stale-while-revalidate=30` "indicates that it is fresh for 600 seconds, and it may continue to be served stale for up to an additional 30 seconds while an asynchronous validation is attempted" ([RFC 5861 §3.1](https://www.rfc-editor.org/rfc/rfc5861.html)). The RFC warns that revalidation only happens if a request arrives inside the window: "If the window is too small, or traffic is too sparse, some requests will fall outside of it, and block until the server can validate the cached response." And on sizing: "with both set to 600, the server must be able to tolerate the response being served from cache for up to 20 minutes."

Support and placement:
- **Browsers:** "Support for setting stale-while-revalidate alongside max-age in your Cache-Control response header is available in Chrome 75 and Firefox 68"; browsers without support "will silently ignore" it ([web.dev, stale-while-revalidate](https://web.dev/articles/stale-while-revalidate)). Check MDN's compatibility table for Safari before relying on it **(Safari support not verified here)**.
- **Service Workers** get "first crack" at a request; the HTTP header only applies to requests the worker forwards with `fetch()` ([web.dev](https://web.dev/articles/stale-while-revalidate)).
- **CDNs and proxies:** Cloudflare documents that "the first request that arrives after expiry triggers revalidation in the background" and later requests receive stale content with an `UPDATING` status until the origin responds ([Cloudflare, Revalidation](https://developers.cloudflare.com/cache/concepts/revalidation/)). nginx honours both extensions from 1.11.10 and offers `proxy_cache_use_stale updating` and `proxy_cache_background_update` (§4).
- `must-revalidate`, `no-cache` and `s-maxage`/`proxy-revalidate` forbid serving stale ([RFC 9111 §4.2.4](https://www.rfc-editor.org/rfc/rfc9111.html)).

The same idea exists one layer up in data libraries: SWR is named after it ("serves cached data first, revalidates in the background", [swr.vercel.app](https://swr.vercel.app/)) and TanStack Query shows stale data while it refetches (§13.1).

### 2.8 Header recipes

**Recommendation** (built from §2.3–§2.7 and MDN's "Common caching patterns"):

| Response | Cache-Control | Validators | Notes |
|---|---|---|---|
| Content-hashed JS/CSS/images (`/assets/app.3f9c.js`) | `public, max-age=31536000, immutable` | Optional | URL changes when content changes ("cache busting"). Use `max-age=2592000` without `public` if responses might be personalised via `Authorization` (MDN) |
| HTML shell of an SPA | `no-cache` | ETag / Last-Modified | MDN: "no-cache would be appropriate — rather than no-store" for main resources |
| Authenticated, read-heavy JSON (reference lists, settings) | `private, no-cache` | ETag (version-derived) | `304` saves transfer and parse |
| Authenticated JSON that changes constantly (order queue) | `private, no-cache` or `no-store` | — | The data library's `staleTime` (§13.1) does the in-tab caching |
| Secrets, tokens, personal-data exports | `no-store` | — | Also keep out of Service Worker caches (§3.5) |
| Public, shared JSON (storefront catalogue) | `public, max-age=60, s-maxage=300, stale-while-revalidate=60, stale-if-error=86400` | ETag | Purge the CDN by tag on change (§7) |
| Errors (5xx) | `no-store` (or a short `max-age` at the CDN as a negative cache) | — | See §10.5 on negative caching |

**Targeted headers.** RFC 9213 defines a convention for cache directives "targeted at specific caches or classes of caches" and "the CDN-Cache-Control response header field, which is targeted at content delivery network (CDN) caches" ([RFC 9213](https://www.rfc-editor.org/rfc/rfc9213.html)). Some CDNs also have their own headers such as `Surrogate-Control` (MDN). Use them to give a CDN a long TTL (because you can purge it) while browsers keep a short one.

---

## 3. Browser-side caches

### 3.1 Browser HTTP cache and cache partitioning

**What.** The browser's private HTTP cache follows §2. Chrome (from version 86) and Firefox **partition** it, so a resource cached while visiting one site is not reused (or detectable) on another. Safari's behaviour was not checked for this document.

**Docs say.**
- Chrome: "As of version 85, Chrome caches resources fetched from the network, using their respective resource URLs as the cache key." This leaked browsing history through timing, so "Chrome will partition its HTTP cache starting in Chrome 86." The new key adds a "Network Isolation Key": "The Network Isolation Key is composed of the top-level site and the current-frame site." Sites are compared as scheme plus eTLD+1 ([Chrome for Developers, cache partitioning](https://developer.chrome.com/blog/http-cache-partitioning)).
- Firefox "double-keys all client-side state by the origin of the resource being loaded and by the top-level site"; the HTTP cache is in the list of network state that is "permanently partitioned by the top-level site" ([MDN, State partitioning](https://developer.mozilla.org/en-US/docs/Web/Privacy/Guides/State_Partitioning)).
- RFC 9111 anticipates this: user agent caches "might include the referring site's identity, thereby "double keying" the cache" (§2).

**What it means.** A shared third-party CDN URL (a font, a library) is no longer "already cached" for users arriving from other sites. Self-host critical assets on your own origin. For a single-origin app like SATURN partitioning changes nothing.

**Limits.** You cannot reliably delete a cached response early. MDN: "The Clear-Site-Data: cache header and directive value can be used to clear browser caches — but has no effect on intermediate caches", and otherwise responses "will remain in the browser cache until max-age expires" ([MDN, HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching)). That is why long `max-age` is reserved for URLs that change when the content changes.

### 3.2 In-memory caches in the page

The data library's cache (TanStack Query's `QueryCache`, SWR's `Map`, the Redux store in RTK Query, Apollo's `InMemoryCache`, Relay's store) is the most effective client cache for API data: it is per tab, holds parsed objects, and knows when to refetch. It is lost on reload unless persisted (§3.4). Part B covers it in depth. **Recommendation:** treat it as the primary client cache for authenticated data, and let HTTP caching add `304` savings underneath.

### 3.3 Web Storage: localStorage and sessionStorage

**Docs say.**
- `localStorage` data "is saved across browser sessions" and "has no expiration time"; keys and values are UTF-16 strings ([MDN, localStorage](https://developer.mozilla.org/en-US/docs/Web/API/Window/localStorage)).
- `sessionStorage` "is partitioned by both origin and browser tabs (top-level browsing contexts)" and is cleared when the tab closes; a new tab opened from a page starts with a copy ([MDN, sessionStorage](https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage)).
- Quota: "Browsers can store up to 5 MiB of local storage, and 5 MiB of session storage per origin"; past that they throw `QuotaExceededError` ([MDN, Storage quotas](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)).
- "LocalStorage should be avoided because it is synchronous and will block the main thread. It is limited to about 5MB and can contain only strings. LocalStorage is not accessible from web workers or service workers" ([web.dev, Storage for the web](https://web.dev/articles/storage-for-the-web)).
- The `storage` event fires in *other* same-origin documents when `localStorage` changes; "The event is not fired on the window that made the change" ([MDN, storage event](https://developer.mozilla.org/en-US/docs/Web/API/Window/storage_event)).

**When to use.** Small preferences (locale, theme, sidebar state, table density). SATURN stores its locale and sidebar state this way.

**When not to.** API response caches of any size (synchronous `JSON.parse` of megabytes on the main thread), anything you need in a Service Worker, and sensitive data.

### 3.4 IndexedDB as a cache and as a query-cache persister

**What.** IndexedDB is "a transactional database system" that stores structured-cloneable objects by key; "Operations performed using IndexedDB are done asynchronously, so as not to block applications" ([MDN, IndexedDB](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API)). Here it is used only as a **persistence layer for the in-memory query cache**, so a reload or a cold start renders the last known data instantly and then revalidates. Using IndexedDB as a large client-side dataset store (querying, indexing, workers) is owned by [04](./04-FRONTEND-RENDERING-OPTIMIZATION.md).

**How it works with TanStack Query.** **Docs say** ([persistQueryClient](https://tanstack.com/query/latest/docs/framework/react/plugins/persistQueryClient)):
- Persisters dehydrate the cache to storage and restore it on start. `PersistQueryClientProvider` makes sure "queries will not start fetching while we are still restoring"; after restoring, queries "will refetch unless the restored data is fresh enough".
- `gcTime` must be at least `maxAge`: otherwise "the stored cache will be discarded after 5 minutes of inactivity". `maxAge` defaults to 24 hours.
- `buster`: "If the cache that is found does not also have that buster string, it will be discarded." Expired, busted, erroring or empty caches trigger `removeClient()`.
- Saves are throttled: the sync and async persisters "throttle this action to happen at most every 1 second".
- The docs' own IndexedDB example notes: "Compared to Web Storage API, Indexed DB is faster, stores more than 5MB, and doesn't require serialization."
- `createAsyncStoragePersister` accepts any storage with `getItem`/`setItem`/`removeItem`; defaults are `key = REACT_QUERY_OFFLINE_CACHE`, `throttleTime = 1000`, `serialize = JSON.stringify` ([createAsyncStoragePersister](https://tanstack.com/query/latest/docs/framework/react/plugins/createAsyncStoragePersister)).

```tsx
// Tested: tsc 5.9.3 --noEmit (strict) against @tanstack/react-query 5.107.1, react-query-persist-client 5.107.1,
// query-async-storage-persister 5.107.1, idb-keyval 6.3.0, @types/react 18 (type-check only; not run in a browser)
import { QueryClient, defaultShouldDehydrateQuery } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';
import { del, get, set } from 'idb-keyval';
import { useMemo, type ReactNode } from 'react';

const DAY = 24 * 60 * 60 * 1000;

// One persisted cache per user AND organization: a shared device never restores someone else's data.
export function makePersister(orgId: string, userId: string) {
  return createAsyncStoragePersister({
    storage: {
      getItem: (key) => get<string>(key),
      setItem: (key, value: string) => set(key, value),
      removeItem: (key) => del(key),
    },
    key: `app-rq:${orgId}:${userId}`,
    throttleTime: 1000,
  });
}

export function makeQueryClient() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } });
  // Only reference data is persisted; it must outlive maxAge in memory too (gcTime >= maxAge).
  client.setQueryDefaults(['reference'], { gcTime: DAY, staleTime: 60 * 60 * 1000, meta: { persist: true } });
  return client;
}

// Render with key={`${orgId}:${userId}`} and a fresh QueryClient per user: the provider restores once per mount
// and keeps its first persister for saving, so a user/org switch must remount it.
export function AppQueryProvider(props: {
  client: QueryClient; orgId: string; userId: string; buildId: string; children: ReactNode;
}) {
  const persister = useMemo(() => makePersister(props.orgId, props.userId), [props.orgId, props.userId]);
  return (
    <PersistQueryClientProvider
      client={props.client}
      persistOptions={{
        persister,
        maxAge: DAY,
        buster: props.buildId, // a new deploy discards caches written by older code
        dehydrateOptions: {
          // Allow-list: successful queries explicitly marked persistable. Everything else stays in memory only.
          shouldDehydrateQuery: (q) => defaultShouldDehydrateQuery(q) && q.meta?.persist === true,
          shouldDehydrateMutation: () => false,
        },
      }}
    >
      {props.children}
    </PersistQueryClientProvider>
  );
}

// On logout: drop memory AND disk copies.
export async function clearClientCaches(client: QueryClient, orgId: string, userId: string) {
  await client.cancelQueries();
  client.clear();
  await makePersister(orgId, userId).removeClient();
}
```

Why the details matter:
- **`setQueryDefaults` reaches restored queries.** In `query-core@5.107.1`, `hydrate()` builds restored queries through `queryCache.build()`, which calls `client.defaultQueryOptions()`, which merges `getQueryDefaults(queryKey)`. So the `gcTime` and `meta` set for `['reference']` apply before any component mounts (verified in source, not in the guides). Setting a global `gcTime: DAY`, as the docs' example does, would keep every inactive query in memory for a day.
- **Remount on user switch.** In 5.107.1, `PersistQueryClientProvider` restores once per mount and its subscription effect depends only on `[client, isRestoring]` (verified in source), so changing `orgId`/`userId` props without a remount would keep saving under the old key.
- **Allow-list, not deny-list.** New queries are not persisted by accident.

**What never to persist** (**Recommendation**):

| Never persist | Why |
|---|---|
| Tokens, session data, API keys | Readable by any script on the origin; outlives logout |
| Personal data (customer names, phones, addresses), payment data | A shared or lost device exposes it; deletion requests cannot reach it |
| Permissions / roles | A revoked permission could still drive the UI offline (the server must enforce anyway) |
| Fast-changing operational data (order queue, stock levels) | Restored data is wrong by the time it renders; it will refetch anyway |
| Data with non-JSON values (`Date`, `Map`, class instances) under the default `JSON.stringify` serializer | Restored values change type silently |
| Anything not namespaced by user and tenant | Cross-account leakage on shared machines |

Good candidates: reference data (governorates, categories, shipping zones), UI-only lists of the user's own saved views, and data needed to show *something* offline.

**Storage limits and eviction.** IndexedDB and the Cache API share a per-origin quota managed by the browser: Chromium allows "up to 60% of the total disk size"; Firefox best-effort is the smaller of 10% of disk or a 10 GiB group limit; Safari (macOS 14 / iOS 17+) about 60% for browser apps. Writes over quota fail with `QuotaExceededError`. Under storage pressure browsers evict whole origins in LRU order ("all of its data, not parts of it, is deleted at the same time"), and Safari with tracking prevention deletes script-written data of origins without user interaction "in the last seven days of browser use". `navigator.storage.persist()` opts out of best-effort eviction ([MDN, Storage quotas and eviction criteria](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)). **Treat every client cache as droppable.**

### 3.5 Service Workers and the Cache API

**What.** A Service Worker is "an event-driven worker registered against an origin and a path" that can intercept requests and act as a programmable proxy; it is "only available in secure contexts", and "APIs such as synchronous XHR and Web Storage can't be used inside a service worker" ([MDN, Service Worker API](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API)). The Cache API stores `Request`/`Response` pairs; "Items in a Cache do not get updated unless explicitly requested; they don't expire unless deleted", and "You are also responsible for periodically purging cache entries" ([MDN, Cache](https://developer.mozilla.org/en-US/docs/Web/API/Cache)).

**Lifecycle.** `install` (populate a versioned cache), `activate` (delete old caches; "The primary use of activate is to clean up resources used in previous versions"), `fetch` (`event.respondWith(...)`). A new worker waits until pages controlled by the old one close, unless it calls `skipWaiting()` ([MDN, Using Service Workers](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers)).

**Strategies.** Names follow Workbox ([workbox-strategies](https://developer.chrome.com/docs/workbox/modules/workbox-strategies)):

| Strategy | Behaviour | Good for | Bad for |
|---|---|---|---|
| Cache first (cache falling back to network) | Serve cache; fetch and store only on miss | Content-hashed assets, fonts | Anything that changes under the same URL |
| Network first (network falling back to cache) | Try network; on failure serve cache | HTML shell, data that must be fresh when online | Slow networks (waits for the network before falling back) |
| Stale-while-revalidate | Serve cache immediately, refresh cache in background. Workbox's version "will always make a revalidation request, regardless of the age of the cached response" | Avatars, non-critical images, icons | Data that must not be shown stale |
| Network only | Never cache | Authenticated API calls, POSTs | Offline |
| Cache only | Only cache (precached files) | Precached app shell | Anything not precached |

```ts
// Tested: tsc 5.9.3 --noEmit with lib ["ES2022","WebWorker"] (type-check only; not run in a browser)
/// <reference lib="webworker" />
declare const self: ServiceWorkerGlobalScope;

const VERSION = 'v1'; // bump on deploy to drop old static/pages caches
const STATIC = `static-${VERSION}`;
const PAGES = `pages-${VERSION}`;
const RUNTIME = 'runtime';
const RUNTIME_MAX_ENTRIES = 100;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(PAGES).then((c) => c.add('/'))); // app shell for offline navigations
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(names.filter((n) => ![STATIC, PAGES, RUNTIME].includes(n)).map((n) => caches.delete(n))),
    ),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/v1/')) return;                  // API data: never in Cache Storage
  if (url.pathname.startsWith('/assets/')) return event.respondWith(cacheFirst(event, STATIC)); // hashed, immutable
  if (req.mode === 'navigate') return event.respondWith(networkFirst(event, PAGES));
  event.respondWith(staleWhileRevalidate(event, RUNTIME));       // e.g. fonts, icons
});

async function cacheFirst(event: FetchEvent, name: string): Promise<Response> {
  const cache = await caches.open(name);
  const hit = await cache.match(event.request);
  if (hit) return hit;
  const res = await fetch(event.request);
  if (res.ok) event.waitUntil(cache.put(event.request, res.clone()));
  return res;
}

async function networkFirst(event: FetchEvent, name: string): Promise<Response> {
  const cache = await caches.open(name);
  try {
    const res = await fetch(event.request);
    if (res.ok) event.waitUntil(cache.put('/', res.clone())); // SPA: every route is the same shell
    return res;
  } catch (err) {
    const shell = await cache.match('/');
    if (shell) return shell;
    throw err;
  }
}

async function staleWhileRevalidate(event: FetchEvent, name: string): Promise<Response> {
  const cache = await caches.open(name);
  const hit = await cache.match(event.request);
  const network = fetch(event.request).then((res) => {
    if (res.ok) event.waitUntil(cache.put(event.request, res.clone()).then(() => trim(cache, RUNTIME_MAX_ENTRIES)));
    return res;
  });
  if (hit) {
    event.waitUntil(network.then(() => undefined, () => undefined)); // refresh in background, swallow errors
    return hit;
  }
  return network;
}

async function trim(cache: Cache, max: number): Promise<void> {
  const keys = await cache.keys(); // a size cap only: key order is not an LRU order
  await Promise.all(keys.slice(0, Math.max(0, keys.length - max)).map((k) => cache.delete(k)));
}

export {};
```

Design choices: the response to the page never waits for `cache.put` (it runs under `event.waitUntil`); a background refresh failure cannot become an unhandled rejection; `/v1/` is skipped so authenticated JSON never lands on disk in Cache Storage. Workbox packages these strategies and adds expiration (`maxEntries`, `maxAgeSeconds`, [workbox-expiration](https://developer.chrome.com/docs/workbox/modules/workbox-expiration)).

**When not to use a Service Worker for data.** When the in-memory library cache plus HTTP `304`s already give the needed behaviour, and you do not need offline support. A Service Worker adds a deploy-time failure mode (an old worker serving an old shell) that must be handled with versioning and an update prompt **(update-UX patterns not covered here)**. Offline policy is owned by [10](./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md).

---

## 4. Edge and intermediary caches: CDN, reverse proxy, API gateway

**What.** Shared caches between users and the origin. A **CDN** caches at many edges near users; a **reverse proxy** (nginx, Varnish) caches in front of the app; an **API gateway** may add response caching, authentication and rate limiting in one hop. MDN groups them as managed caches: "the stored response can be deleted at any time through dashboard operations, API calls, restarts, and so on" ([MDN, HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching)).

**How it works.**
- **Cache key.** URL plus `Vary` headers by default; CDNs let you include or exclude query strings, headers, cookies ([Cloudflare, Cache keys](https://developers.cloudflare.com/cache/how-to/cache-keys/)). A key that ignores something the response depends on (tenant, language, auth) leaks data between users.
- **Request collapse.** "if multiple identical requests arrive at a shared cache at the same time, the intermediate cache will forward a single request on behalf of itself to the origin". MDN warns this happens "even if max-age=0 or no-cache is given in the response" and that personalised responses should be marked `private` to avoid it ([MDN, HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching)).
- **nginx** ([ngx_http_proxy_module](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)):
  - `proxy_cache_lock on`: "only one request at a time will be allowed to populate a new cache element"; others wait up to `proxy_cache_lock_timeout` (default 5s), after which "the request will be passed to the proxied server, however, the response will not be cached."
  - `proxy_cache_use_stale updating`: "permits using a stale cached response if it is currently being updated"; also `error`, `timeout`, `http_500`… for stale-on-error.
  - `proxy_cache_background_update on`: "Allows starting a background subrequest to update an expired cache item, while a stale cached response is returned to the client."
  - The `stale-while-revalidate` and `stale-if-error` response extensions are honoured since 1.11.10, with lower priority than the directives.
- **Tag-based purge.** Fastly: "Surrogate keys allow you to selectively purge related content" using the `Surrogate-Key` response header; Fastly strips it before delivery ([Fastly, surrogate keys](https://www.fastly.com/documentation/guides/full-site-delivery/purging/working-with-surrogate-keys/)). Cloudflare uses a `Cache-Tag` header with comma-separated tags, removes it before the response reaches visitors, and warns: "Be careful when purging. A cache MISS can cause execution delays by requiring a fetch from your origin server" ([Cloudflare, purge by cache-tags](https://developers.cloudflare.com/cache/how-to/purge-cache/purge-by-tags/)).

**When to use.** Public or semi-public data read by many users: storefront catalogue, images, static assets, public APIs. A reverse-proxy cache with `proxy_cache_lock` is also a cheap stampede guard for expensive public endpoints.

**When not to.** Per-user authenticated business data (the cache key would need the user, giving a near-zero hit ratio), or data where a purge delay is unacceptable.

**Trade-offs.** Purges are eventually consistent across edges and have API limits **(limits vary by vendor; not verified here)**. The origin must emit tags/keys on every response. A long CDN TTL is only safe when you can purge.

---

## 5. Server-side caches: in-process, Redis, database

### 5.1 In-process cache versus Redis

| | In-process (per Node process) | Redis (shared) |
|---|---|---|
| Latency | A `Map` lookup, no network | A network round trip |
| Scope | One process: N servers hold N copies | All servers share one copy |
| Coherence | Each process can hold a different version; invalidation must reach every process | One copy; invalidation is one `DEL` |
| Memory | Counts against the Node heap; large caches lengthen GC pauses **(not measured here)** | Separate memory budget (`maxmemory`) |
| Survives deploys | No: "cold start" after every restart | Yes |
| Failure mode | None extra | Redis outage: fail open (load spike on the DB) or fail closed |

**Docs say** (AWS Builders' Library, Tier 2): in-memory caches are "susceptible to "cold start" issues" where "a new server launches with a completely empty cache", and with local caches "the downstream load is now proportional to the service's fleet size"; external caches reduce coherence issues but need code "to deal with cache fleet unavailability", because falling back to the dependency during an outage "will cause an atypical spike in traffic to the downstream service" ([Caching challenges and strategies](https://aws.amazon.com/builders-library/caching-challenges-and-strategies/)).

**Recommendation.** In-process for small, hot, rarely-changing data where a few seconds of per-process staleness is fine (feature flags, tax tables, governorate lists) with a short TTL. Redis for anything that must be consistent across servers or is expensive to compute. Both together form a two-tier cache; Redis "client-side caching" (§5.5) is the built-in way to keep the first tier coherent.

```ts
// Tested: node 24.19.0 (type stripping) — LRU eviction order, expiry at exactly ttl, constructor validation
// Bounded in-process LRU with per-entry TTL. Map keeps insertion order; re-inserting on read moves a key to the end.
export class LruTtlCache<V> {
  private readonly map = new Map<string, { value: V; expiresAt: number }>();
  private readonly maxEntries: number;
  private readonly now: () => number;
  constructor(maxEntries: number, now: () => number = Date.now) {
    this.maxEntries = maxEntries;
    this.now = now;
    if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new RangeError('maxEntries must be a positive integer');
  }
  get(key: string): V | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= this.now()) { this.map.delete(key); return undefined; }
    this.map.delete(key); this.map.set(key, hit); // mark as most recently used
    return hit.value;
  }
  set(key: string, value: V, ttlMs: number): void {
    this.map.delete(key);
    this.map.set(key, { value, expiresAt: this.now() + ttlMs });
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value as string; // least recently used
      this.map.delete(oldest);
    }
  }
  delete(key: string): void { this.map.delete(key); }
  get size(): number { return this.map.size; }
}
```

A size bound is not optional: an unbounded `Map` keyed by request parameters is a memory leak. Libraries such as `lru-cache` add size-by-bytes and stale-serving options **(not evaluated here; see [07](./07-TOOLS-AND-TECHNOLOGY-COMPARISON.md))**.

### 5.2 Redis caching patterns

| Pattern | Read path | Write path | Consistency | Use when |
|---|---|---|---|---|
| **Cache-aside** (lazy loading) | App reads Redis; on miss reads DB and writes Redis with TTL | App writes DB, then deletes (or updates) the key | Stale until TTL or delete; race windows (§7.2) | Default for read-heavy data |
| **Read-through** | App asks the cache; the cache layer loads from DB on miss | — | Same as cache-aside, logic centralised | A caching library or proxy owns loading |
| **Write-through** | Reads from cache | Write goes to cache and synchronously to DB | Cache and DB agree after each write | Data read right after it is written |
| **Write-behind** (write-back) | Reads from cache | Write goes to cache; DB updated asynchronously | DB lags; data loss possible if the cache fails before flush | Very high write rates that tolerate loss or have a durable queue |
| **Refresh-ahead / prefetch** | Reads hit a cache that is refreshed before expiry or replicated from the DB | DB is the write target | Near-fresh; costs work for unread keys | Hot keys with predictable access (§8, §10.3) |

**Docs say** ([redis.io, caching solutions](https://redis.io/solutions/caching/); [redis.io, cache-aside tutorial](https://redis.io/tutorials/howtos/solutions/microservices/caching/)):
- Cache-aside "is the most common way to use Redis as a cache" and "an excellent choice for read-heavy applications when cache misses are acceptable".
- "The cache-aside pattern (also called lazy loading) is a caching strategy where the application is responsible for reading and writing to both the cache and the database. Unlike a read-through cache where the cache itself manages database lookups, cache-aside gives the application full control over when data enters the cache."
- Write-through: "the updates to the cache are synchronous and flow through the cache to the database. The write-through pattern favors data consistency between the cache and the data store."
- Write-behind: the application "writes to only one place" and Redis Enterprise "asynchronously updates the backend database". (Write-through/behind as described there are Redis Enterprise / Redis Data Integration features; with open-source Redis you implement them in your code or a queue.)
- Cache prefetching: "The data is replicated to Redis Enterprise as it changes in the system of record, so the data arrives in the cache before the application needs to read it."

### 5.3 TTL and eviction in Redis

**Docs say** ([redis.io, Key eviction](https://redis.io/docs/latest/develop/reference/eviction/); [SET](https://redis.io/docs/latest/commands/set/); [EXPIRE](https://redis.io/docs/latest/commands/expire/)):
- `SET key value EX seconds` / `PX milliseconds` set value and TTL atomically; `NX` = "Only set the key if it does not already exist." Newer servers add conditional `IFEQ`/`IFNE` options.
- Keys expire "in two ways: a passive way and an active way" (on access, and by background sampling).
- `maxmemory` caps memory; `0` means no limit and is "the default behavior for 64-bit systems". On replicated or persisted instances leave headroom for replication/AOF buffers, which are not counted.
- Policies (`maxmemory-policy`):

| Policy | Evicts | Note from the docs |
|---|---|---|
| `noeviction` | Nothing; writes that add data fail | Reads still work |
| `allkeys-lru` | Least recently used, any key | "a good default option if you have no reason to prefer any others" |
| `allkeys-lfu` | Least frequently used, any key | Available "Starting with Redis 4.0"; approximated with a Morris counter that decays (by default every minute) |
| `allkeys-lrm` | Least recently *modified* | "Starting with Redis 8.6"; "only updates the timestamp on write operations, not read operations" |
| `allkeys-random` | Random | When all keys are accessed about equally |
| `volatile-lru` / `volatile-lfu` / `volatile-lrm` / `volatile-random` | Same, only keys with a TTL | "behave like noeviction if no keys have an associated expiration" |
| `volatile-ttl` | Shortest remaining TTL first | When your code can rank keys by assigning short TTLs |

- LRU and LFU are **approximated**: Redis "samples a small number of keys at random and then evicts the ones with the longest time since last access", tunable with `maxmemory-samples`.
- Running cache and persistent keys in one instance with a `volatile-*` policy works, but "you should consider running two separate Redis instances in a case like this, if possible." From Redis 8.12, individual keys can be protected from eviction with `BLESS` commands.
- Hit ratio: `keyspace_hits / (keyspace_hits + keyspace_misses) * 100` from `INFO stats`; check `evicted_keys` and `expired_keys` when it is low.

**Recommendation.** A dedicated cache instance with `allkeys-lru` (or `allkeys-lfu` for skewed, stable popularity) and a `maxmemory` below the box's RAM. Never share an eviction-enabled instance with data that must not disappear (sessions, rate-limit counters, locks) unless those keys are protected.

### 5.4 A tested cache-aside helper

Requirements it meets: tenant-prefixed keys (§9), one load per key under concurrency (§10.1), TTL jitter (§10.4), negative caching (§10.5), bulk invalidation by version bump (§7), and fail-open when Redis errors.

```ts
// Tested: node 24.19.0 with ioredis-mock 9.0.0 (types: ioredis 6.1.1) and ioredis-mock 8.13.1 (types: ioredis 5.11.1):
// 50 concurrent misses → 1 DB read; tenant keys isolated; TTL within ±10%; negative entries cached with their own TTL;
// DEL invalidation; namespace version bump defeats a slow loader that finishes after invalidation; Redis error → falls back to DB.
import type { Redis } from 'ioredis';
import { singleflight } from './singleflight.ts';

type Envelope<V> = { v: V } | { miss: true };

export interface CacheAsideOptions {
  ttlSeconds: number;         // positive entries
  negativeTtlSeconds: number; // "not found" entries
  jitterRatio?: number;       // 0.1 => TTL is spread over [ttl*0.9, ttl*1.1]
}

export function createCacheAside(redis: Redis, opts: CacheAsideOptions) {
  const sf = singleflight<unknown>();
  const jitter = opts.jitterRatio ?? 0.1;
  const ttlWithJitter = (base: number) =>
    Math.max(1, Math.round(base * (1 - jitter + Math.random() * 2 * jitter)));

  // Namespace version: bumping it makes every old key unreachable (they then age out by TTL).
  const versionKey = (tenant: string, ns: string) => `t:${tenant}:${ns}:ver`;
  async function currentVersion(tenant: string, ns: string): Promise<string> {
    return (await redis.get(versionKey(tenant, ns))) ?? '0';
  }

  async function get<V>(
    tenant: string, ns: string, id: string,
    load: () => Promise<V | null>,
  ): Promise<V | null> {
    let key: string;
    try {
      key = `t:${tenant}:${ns}:v${await currentVersion(tenant, ns)}:${id}`;
      const raw = await redis.get(key);
      if (raw !== null) {
        const env = JSON.parse(raw) as Envelope<V>;
        return 'miss' in env ? null : env.v;
      }
    } catch {
      return load(); // Redis down or bad entry: fail open to the source of truth (watch DB load!)
    }
    return sf(key, async () => {
      const value = await load();
      const env: Envelope<V> = value === null ? { miss: true } : { v: value };
      const ttl = ttlWithJitter(value === null ? opts.negativeTtlSeconds : opts.ttlSeconds);
      try { await redis.set(key, JSON.stringify(env), 'EX', ttl); } catch { /* best effort */ }
      return value;
    }) as Promise<V | null>;
  }

  async function invalidateOne(tenant: string, ns: string, id: string): Promise<void> {
    await redis.del(`t:${tenant}:${ns}:v${await currentVersion(tenant, ns)}:${id}`);
  }
  async function invalidateNamespace(tenant: string, ns: string): Promise<void> {
    await redis.incr(versionKey(tenant, ns));
  }
  return { get, invalidateOne, invalidateNamespace };
}
```

Limitations: the version lookup costs one extra `GET` per read (cache it in-process for a second, or use per-entity versions); the coalescing is per process, so N servers can still send N loads (add a lock, §10.2, if that matters); fail-open on a Redis outage sends every read to the database, so pair it with a circuit breaker ([10](./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md)).

### 5.5 Redis client-side caching (tracking)

**Docs say** ([redis.io, client-side caching reference](https://redis.io/docs/latest/develop/reference/client-side-caching/); [client guide](https://redis.io/docs/latest/develop/clients/client-side-caching/)): an application can keep Redis replies in its own memory, and Redis "Tracking" tells it when to drop them. Two modes: "In the default mode, the server remembers what keys a given client accessed, and sends invalidation messages when the same keys are modified." In "broadcasting mode, the server does not attempt to remember what keys a given client accessed" and clients subscribe to key prefixes instead. Invalidations are also sent when a key expires or is evicted. RESP3 (Redis 6+) carries data and invalidations on one connection.

**Recommendation.** This is the principled way to run a two-tier cache. Whether your Node client supports it, and how, depends on the client and version **(ioredis/node-redis client-side caching support not verified here)**.

### 5.6 The database's own cache

PostgreSQL caches pages in `shared_buffers` ("The default is typically 128 megabytes"; "a reasonable starting value for shared_buffers is 25% of the memory in your system" on a dedicated server with 1 GB or more) and also "relies on the operating system cache" ([PostgreSQL, Resource consumption](https://www.postgresql.org/docs/current/runtime-config-resource.html)). A materialized view is a stored query result: faster to read, but "the data is not always current" until refreshed ([PostgreSQL, Materialized views](https://www.postgresql.org/docs/current/rules-materializedviews.html)). Tuning, `REFRESH … CONCURRENTLY` and summary tables are owned by [05](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md).

---

## 6. Choosing a TTL

**Docs say.** AWS: the TTL "is chosen based on client requirements, such as how tolerant the client can be to stale data, and how static the data is" ([AWS Builders' Library](https://aws.amazon.com/builders-library/caching-challenges-and-strategies/)). There is no correct universal value; TkDodo on `staleTime`: "There is also no "correct" value for staleTime" ([React Query as a State Manager](https://tkdodo.eu/blog/react-query-as-a-state-manager), Tier 2).

**Recommendation: decide from three questions.**
1. **How wrong can a stale value be before it hurts?** A stale product name is cosmetic; a stale stock level can oversell; a stale permission is a security bug. The answer bounds the TTL.
2. **Is there an invalidation signal?** If every write can trigger a delete/purge/event (§7), the TTL is only a safety net and can be long. Without one, the TTL is the staleness bound and must be short.
3. **What does a miss cost, and how many readers share the entry?** High cost and many readers justify stampede protection (§10) rather than a longer TTL.

| Data (e-commerce admin examples) | Client `staleTime` | Server/Redis TTL | HTTP | Invalidation |
|---|---|---|---|---|
| Governorates, categories, shipping zones | 1 h – `Infinity` | 1 h – 1 day | `private, no-cache` + ETag | On admin edit; deploy buster |
| Product catalogue page | 30–60 s | 1–5 min | `private, no-cache` + ETag (admin) / `s-maxage` (storefront) | On product write (tag purge) |
| Order list / queue | 10–30 s | none or ≤ 10 s | `no-store` or `private, no-cache` | After each mutation (§13.8) |
| Stock on hand | 0–10 s | none, or seconds with event invalidation | `no-store` | On every movement |
| Dashboards / aggregates | 1–5 min | 1–15 min, or a materialized view | `private, no-cache` | Scheduled refresh |
| Permissions, session | `'static'` until login/logout | Session TTL | `no-store` | On role change (server-side check always) |

Add **jitter** (±10% in §5.4) so keys written together do not expire together (§10.4). Use a **negative-cache** TTL that is much shorter than the positive one (§10.5).

---

## 7. Invalidation strategies

### 7.1 The strategies

| Strategy | Mechanism | Layer | Pros | Cons |
|---|---|---|---|---|
| **TTL** | Entries expire after N seconds | All | Simple; self-healing | Staleness up to TTL; synchronised expiry → stampede |
| **Explicit delete / purge** | Write path deletes the key or purges a URL | Redis, CDN, client (`invalidateQueries`) | Fresh soon after writes | Must know every affected key; races (§7.2); purge latency at CDNs |
| **Tag / surrogate-key purge** | Responses carry tags; purge all objects with a tag | CDN (`Surrogate-Key`, `Cache-Tag`), RTK Query tags, TanStack key prefixes | One write invalidates many derived pages | Tag bookkeeping on every response |
| **Versioned keys / URLs** | Put a version in the key or URL; bump it to switch | HTTP (hashed asset names), Redis (§5.4), persisters (`buster`) | Atomic switch; no delete needed; immune to slow writers | Old entries linger until TTL/eviction; one extra read for the version |
| **Event-driven** | DB change events (outbox, CDC, pub/sub) trigger deletes in all layers | Redis, in-process, clients | Decoupled; reaches every process | Infrastructure; ordering and delivery guarantees; owned by [06](./06-REALTIME-AND-STREAMING-DATA.md) |
| **Client-driven revalidation** | `no-cache` + ETag; refetch on focus/mount | HTTP, data libraries | Always current when it matters | A round trip per read |

**Recommendation.** Combine: a TTL as the safety net, explicit/tag invalidation on writes for freshness, and versioned keys where you need atomic bulk invalidation.

### 7.2 The cache-aside race and how to close it

With cache-aside, a reader can load an old value from the database, get delayed, and write it into the cache *after* a writer updated the database and deleted the key. The cache then holds the old value until TTL. The tested helper in §5.4 shows that a **namespace version bump** closes this for bulk invalidation: the slow reader writes into the old version's key, which nobody reads any more.

**Recommendation** for single-key invalidation:
1. Delete the key **after** the database transaction commits (never before, never inside it).
2. Keep a TTL on every entry so any leftover stale value has a bound.
3. For data where the window matters, use a per-entity version (an `updated_at` or a counter in the key), or write the new value from the write path (write-through) instead of deleting.
4. Do not "update the cache in place" from two writers without a compare step (`SET … IFEQ` on servers that support it, or a Lua script).

---

## 8. Cache warming

**What.** Loading entries before users ask for them: after a deploy, after a flush, or before a known peak.

**How.** (a) Replay the top-N keys from access logs or `INFO`/hit statistics. (b) Run the expensive queries on a schedule and write the results (refresh-ahead). (c) For CDNs, request the important URLs from each region **(CDN-specific prefetch APIs not verified here)**. (d) On the client, prefetch on intent (owned by [01 §5](./01-DATA-FETCHING-FUNDAMENTALS.md#5-preloading-and-prefetching)) or restore a persisted cache (§3.4).

**When to use.** Cold-start load spikes (AWS: a fleet-wide flush or deploy can cause "a burst of requests to the dependent service as it fills its cache"), predictable morning peaks, expensive dashboards.

**When not to.** Large keyspaces with a long tail: warming fills memory with entries nobody reads and evicts the useful ones. **Recommendation:** warm the few hot keys and protect the rest with request coalescing (§10.1), which handles cold starts without guessing.

---

## 9. Cache partitioning

Three different meanings, all important:

1. **Browser HTTP cache partitioning** (privacy, automatic): §3.1. You do not control it; know that cross-site cache sharing is gone.
2. **Keyspace partitioning by tenant** (security, your job). In a multi-tenant system every cache key that holds tenant data must start with the tenant: `t:{orgId}:product:v{n}:{id}` (§5.4). Benefits: no cross-tenant leak through a key collision; per-tenant invalidation with one version bump; per-tenant metrics with `SCAN MATCH t:{orgId}:*` (never `KEYS` in production **(general Redis guidance, not re-verified here)**). The same rule applies to client caches: put the tenant in the TanStack Query key root (`['org', orgId, 'orders', …]`, §13.2) and in persister keys (§3.4), and call `queryClient.clear()` when the user or tenant changes.
3. **Physical partitioning** (scale). Redis Cluster shards keys by hash slot; keys that must be operated on together can share a slot with hash tags `{…}` **(Redis Cluster not covered by the pages fetched here)**. Separate instances for cache vs persistent data (§5.3).

---

## 10. Cache stampede prevention

**What.** "When a frequently-accessed cache item expires, multiple requests to that item can trigger a cache miss and start regenerating that same item at the same time. This phenomenon, known as cache stampede, severely limits the performance of databases and web servers" (Vattani, Chierichetti, Lowenstein, [Optimal Probabilistic Cache Stampede Prevention](https://www.vldb.org/pvldb/vol8/p886-vattani.pdf), VLDB 2015). AWS calls it the "thundering herd" and uses "request coalescing" ([AWS Builders' Library](https://aws.amazon.com/builders-library/caching-challenges-and-strategies/)).

```mermaid
sequenceDiagram
  participant R1 as Request 1
  participant R2 as Requests 2..N
  participant C as Cache
  participant SF as Coalescer / lock
  participant DB as Database
  R1->>C: GET key (miss)
  R2->>C: GET key (miss)
  R1->>SF: load(key)
  R2->>SF: load(key)
  Note over SF: first caller starts the load,<br/>others wait on the same promise
  SF->>DB: one query
  DB-->>SF: rows
  SF->>C: SET key EX ttl±jitter
  SF-->>R1: value
  SF-->>R2: same value
```

### 10.1 Request coalescing (singleflight)

Concurrent misses for the same key in one process share one load. This is the server-side twin of client-side deduplication ([01 §8.1](./01-DATA-FETCHING-FUNDAMENTALS.md#81-request-deduplication)); the difference is what happens around it (cache write, TTL).

```ts
// Tested: node 24.19.0 — 100 concurrent calls → 1 load; a synchronous throw inside load() rejects every waiting caller
// and is not remembered; an async rejection is shared once, then forgotten; the next call after settling loads again.
export function singleflight<V>() {
  const inFlight = new Map<string, Promise<V>>();
  return function run(key: string, load: () => Promise<V>): Promise<V> {
    const existing = inFlight.get(key);
    if (existing) return existing;
    let p: Promise<V>;
    try {
      p = Promise.resolve(load()); // a synchronous throw becomes a rejection below
    } catch (err) {
      p = Promise.reject(err);
    }
    const shared = p.finally(() => {
      if (inFlight.get(key) === shared) inFlight.delete(key); // forget once settled, success or failure
    });
    inFlight.set(key, shared);
    return shared;
  };
}
```

Scope: one process. Across N servers, up to N loads still happen; that is often acceptable. Shared caches do the same at the edge (request collapse, `proxy_cache_lock`, §4).

### 10.2 Locks for cross-process rebuilds

```ts
// Tested: node 24.19.0 with ioredis-mock (EVAL supported) — two concurrent callers: exactly one runs; lock released;
// a lock held by someone else is never deleted by our release.
import type { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';

const RELEASE = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

export async function withRebuildLock<T>(redis: Redis, key: string, ttlMs: number, fn: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false }> {
  const token = randomUUID();
  const ok = await redis.set(key, token, 'PX', ttlMs, 'NX');
  if (ok !== 'OK') return { ran: false }; // someone else is rebuilding: serve stale or wait
  try {
    return { ran: true, value: await fn() };
  } finally {
    await redis.eval(RELEASE, 1, key, token); // never delete a lock another process now holds
  }
}
```

**Docs say** ([redis.io, distributed locks](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/)): the random value is used "to release the lock in a safe way, with a script that tells Redis: remove the key only if it exists and the value stored at the key is exactly the one I expect to be." The same page explains why a single instance with a replica cannot guarantee mutual exclusion ("Redis replication is asynchronous") and describes Redlock.

**Recommendation.** For cache rebuilds a lock only needs to *reduce duplicate work*, so a single-instance lock is fine: if it fails, two processes rebuild the same value. Never use it to protect correctness (money, stock); use database transactions/constraints for that. Callers that lose the lock should serve the stale value (§10.4) rather than spin.

### 10.3 Probabilistic early expiration (XFetch)

**Docs say** (the VLDB paper): instead of everyone missing at the same instant, each reader recomputes *early* with a probability that rises as expiry approaches. The paper's `XFetch(key, ttl; β = 1)` recomputes when `Time() − Δ·β·log(rand()) ≥ expiry`, where Δ is the time the last recomputation took, stored with the value; the authors report the approach is "theoretically optimal".

```ts
// Tested: node 24.19.0 — with Δ = 1 s and β = 1, measured P(early recompute) over 20 000 trials at 3 s / 1 s / 0.1 s
// before expiry: 0.050 / 0.365 / 0.908, matching exp(-gap/Δ) = 0.050 / 0.368 / 0.905; end-to-end write/read works.
export interface XEntry<V> { value: V; deltaMs: number; expiryMs: number }

export function shouldRecomputeEarly(entry: XEntry<unknown>, nowMs: number, beta = 1, rand = Math.random): boolean {
  const r = rand() || Number.MIN_VALUE; // ln(0) would be -Infinity
  return nowMs - entry.deltaMs * beta * Math.log(r) >= entry.expiryMs;
}

export async function xfetch<V>(
  read: () => Promise<XEntry<V> | null>,
  write: (e: XEntry<V>) => Promise<void>,
  recompute: () => Promise<V>,
  ttlMs: number, beta = 1, now: () => number = Date.now,
): Promise<V> {
  const entry = await read();
  if (entry && !shouldRecomputeEarly(entry, now(), beta)) return entry.value;
  const start = now();
  const value = await recompute();
  const deltaMs = now() - start;
  await write({ value, deltaMs, expiryMs: now() + ttlMs });
  return value;
}
```

From the formula, the early-recompute probability at a gap *g* before expiry is `exp(−g/(Δ·β))`, so a larger β recomputes earlier (derived, and confirmed by the measurement above). Store `expiry` in the value if your cache cannot return it.

### 10.4 Serve stale while refreshing (soft and hard TTL), and jitter

**Docs say** (AWS): "use two TTLs: a soft TTL and a hard TTL. The client will attempt to refresh cached items based on the soft TTL, but if the downstream service is unavailable or otherwise doesn't respond to the request, then the existing cache data will continue to be used until the hard TTL is reached." This is `stale-while-revalidate` + `stale-if-error` inside your own process.

```ts
// Tested: node 24.19.0 — fresh hit; stale hit returns the old value and starts ONE background refresh even with
// two stale reads; failed refresh keeps serving stale (error reported, no unhandled rejection); past hard TTL the error surfaces.
import { singleflight } from './singleflight.ts';

export function createSwrCache<V>(opts: { softMs: number; hardMs: number; now?: () => number; onRefreshError?: (e: unknown) => void }) {
  if (opts.hardMs < opts.softMs) throw new RangeError('hardMs must be >= softMs');
  const now = opts.now ?? Date.now;
  const store = new Map<string, { value: V; at: number }>(); // bound it (§5.1) in real use
  const sf = singleflight<V>();

  const refresh = (key: string, load: () => Promise<V>) =>
    sf(key, async () => {
      const value = await load();
      store.set(key, { value, at: now() });
      return value;
    });

  return async function get(key: string, load: () => Promise<V>): Promise<V> {
    const hit = store.get(key);
    const age = hit ? now() - hit.at : Infinity;
    if (hit && age < opts.softMs) return hit.value;
    if (hit && age < opts.hardMs) {
      refresh(key, load).catch((e) => opts.onRefreshError?.(e)); // never an unhandled rejection
      return hit.value;
    }
    return refresh(key, load);
  };
}
```

**Jitter.** Entries written at the same moment (a warm-up, a bulk import) expire at the same moment. Randomising TTL by ±10% (§5.4) spreads the misses.

### 10.5 Negative caching

AWS: "cache the error response (that is, we use a "negative cache") using a different TTL than positive cache entries" and "Don't cause or amplify an outage by repeatedly asking for the same downstream resource and discarding the error responses." Cache "not found" with a short TTL (the §5.4 helper stores `{ miss: true }` with `negativeTtlSeconds`), so scans for missing IDs do not hammer the database. Do not negatively cache authorisation failures or transient 5xx for long.

### 10.6 Which technique when

| Technique | Prevents | Cost | Use when |
|---|---|---|---|
| Request coalescing | N concurrent loads per process → 1 | A `Map` of promises | Always, for expensive loads |
| Rebuild lock | N processes rebuilding → 1 | One Redis round trip; lock TTL tuning | Very expensive rebuilds across many servers |
| Probabilistic early expiration | Synchronised misses at expiry | Store Δ and expiry; a few early recomputes | Hot keys with costly recomputation |
| Soft/hard TTL (serve stale) | User-visible latency and error during refresh | Data up to hard TTL old | Data that may be briefly stale |
| TTL jitter | Mass expiry of keys written together | None | Always |
| Negative caching | Repeated misses for absent keys | Short-lived "miss" entries | Lookups by user-supplied IDs |
| Edge collapse (`proxy_cache_lock`, CDN collapse) | Herds at the proxy/CDN | Config | Shared, cacheable endpoints |

---

## 11. Consistency: stale reads and read-your-writes

**What.** A cache trades freshness for speed. The questions are *how* stale a read can be and *who* sees what after a write.

| Guarantee | Meaning | Breaks when | How to get it |
|---|---|---|---|
| Bounded staleness | Reads are at most T old | Stacked layers add their TTLs (§1) | Short TTLs per layer, or invalidation on write |
| Read-your-writes | After I write, I see my write | My next read hits a cache (browser, CDN, Redis, a replica) that still has the old value | Update or invalidate the client cache from the mutation (§13.8); bypass shared caches for the writer; delete Redis keys after commit; read from the primary right after a write ([05](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md) for replicas) |
| Monotonic reads | I never see newer then older data | Two caches or replicas with different ages answer alternately | Pin a user to one replica; carry a version and ignore older responses |
| Cross-user freshness | Others see my write soon | Their caches are fresh but wrong | Short `staleTime`, refetch on focus, push invalidations ([06](./06-REALTIME-AND-STREAMING-DATA.md)) |

**On the client (TanStack Query).** Read-your-writes comes from the mutation: write the server's response into the cache with `setQueryData` and/or `invalidateQueries` the affected keys (§13.8). Optimistic updates (§13.10) go further and show the write before the server confirms it. Late responses can overwrite newer data; `cancelQueries` before an optimistic write prevents that (§13.10).

**Recommendation.** Write down, per data type, which guarantee the UI promises. Stock and money screens usually need read-your-writes and short staleness; catalogue and reporting screens can tolerate minutes.

---
# Part B — State management

## 12. Kinds of state and where each belongs

**What.** The glossary ([RESEARCH_PLAN §4](./RESEARCH_PLAN.md#4-shared-terminology-all-documents-use-these-meanings)) defines five kinds. Most state bugs in data-heavy apps come from storing one kind in the tool built for another: server data copied into `useState` or Redux goes stale; filters kept in component state are lost on reload and cannot be shared; derived totals stored as state drift from their inputs.

| Kind | Owner of truth | Examples (e-commerce admin) | Put it in | Do not put it in |
|---|---|---|---|---|
| **Server state** | The server; the client holds a cache | Orders, products, stock, customers | TanStack Query / SWR / RTK Query / Apollo / Relay | `useState`, Zustand, Context (copies go stale) |
| **URL state** | The URL | Filters, sort, search text, page/cursor, selected tab, open record id | The router (`useSearchParams`, path params) | Component state (lost on reload, not shareable) |
| **Client (UI) state** | The client, this session | Row selection, open panels, draft form values, modal visibility | `useState`/`useReducer` locally; Zustand/Redux when many distant components share it | The query cache; the URL (unless shareable) |
| **Persistent client state** | The client across sessions | Locale, theme, table density, last-used warehouse | `localStorage` via a store's persist middleware; the server if it must follow the user across devices | `sessionStorage` (per tab) |
| **Derived state** | Computed | Totals, counts, filtered/sorted views, "can submit" | Compute during render (`useMemo` if expensive) or a selector (`select`, Zustand selector) | Any store (it will drift) |

**Docs say** ([react.dev, Choosing the state structure](https://react.dev/learn/choosing-the-state-structure)): "Avoid redundant state. If you can calculate some information from the component's props or its existing state variables during rendering, you should not put that information into that component's state." TkDodo (Tier 2) on server state: "resist the urge to sync server data to a different state manager" ([React Query as a State Manager](https://tkdodo.eu/blog/react-query-as-a-state-manager)).

```mermaid
flowchart TD
  A[New piece of state] --> B{Does the server own it?}
  B -- yes --> S[Server-state library cache<br/>key = what was asked for]
  B -- no --> C{Should a link or reload reproduce it?}
  C -- yes --> U[URL: search params / path]
  C -- no --> D{Can it be computed from other state?}
  D -- yes --> X[Derive during render / selector]
  D -- no --> E{Must it survive a reload?}
  E -- yes --> P[Persisted client store<br/>localStorage, small values only]
  E -- no --> F{Used by distant components?}
  F -- yes --> Z[Zustand / Redux / Context]
  F -- no --> L[useState / useReducer]
```

**Recommendation.** URL state feeds the server-state key: the filters parsed from the URL *are* the query key (§13.11). Nothing in between copies them.

---

## 13. TanStack Query in depth

### 13.1 The cache model: `staleTime` versus `gcTime`

**How it works.** Each query key maps to one `Query` in the `QueryCache`. Components subscribe through observers (`useQuery`). Two independent timers govern it:

| | `staleTime` | `gcTime` |
|---|---|---|
| Question it answers | "May I refetch this now?" | "May I delete this from memory?" |
| Starts | When data arrives | When the last observer unmounts |
| Default | `0` (data is stale immediately) | 5 minutes (`Infinity` during SSR) |
| Effect when exceeded | Next trigger (mount, focus, reconnect, invalidation) refetches in the background, showing cached data meanwhile | Query and data are removed; the next mount shows a hard loading state |
| Special values | `Infinity`: only manual invalidation refetches. `'static'`: never refetches, "even if the Query is invalidated manually" | `Infinity` disables GC; the maximum is about 24 days (`setTimeout` limit) |

**Docs say** ([Important Defaults](https://tanstack.com/query/latest/docs/framework/react/guides/important-defaults); [useQuery reference](https://tanstack.com/query/latest/docs/framework/react/reference/useQuery)):
- "Query instances via useQuery or useInfiniteQuery by default consider cached data as stale."
- Stale queries refetch automatically in the background when a new instance of the query mounts, when the window is refocused and when the network reconnects. `refetchInterval` is "independent of the staleTime setting". "Setting staleTime is the recommended way to avoid excessive refetches".
- `'static'` vs `Infinity`: "queryClient.invalidateQueries() can invalidate a query with staleTime: Infinity, but has no effect on staleTime: 'static'". Use `'static'` for "feature flags fetched at boot, user permissions loaded at login, static reference tables."
- "By default, "inactive" queries are garbage collected after 5 minutes."
- The [Caching guide](https://tanstack.com/query/latest/docs/framework/react/guides/caching) walks the lifecycle: when a second instance mounts, "that data is immediately returned from the cache" while a background refetch runs; after the last unmount a garbage-collection timeout of `gcTime` starts.

**Recommendation.** Set `staleTime` per data type (§6), not one global number for everything. TkDodo shows the per-prefix form, `queryClient.setQueryDefaults(todoKeys.all, { staleTime: 1000 * 60 })` ([React Query as a State Manager](https://tkdodo.eu/blog/react-query-as-a-state-manager), Tier 2). Note from [01 §5.3](./01-DATA-FETCHING-FUNDAMENTALS.md#53-data-prefetching-with-tanstack-query-v5): with `staleTime: 0` a loader-prefetched query refetches again on mount.

### 13.2 Query keys, key factories and `queryOptions`

**Docs say** ([Query Keys](https://tanstack.com/query/latest/docs/framework/react/guides/query-keys)): keys must be top-level arrays, serialisable with `JSON.stringify`, "and unique to the query's data". "Query Keys are hashed deterministically": object property order does not matter and `{ page, status, other: undefined }` equals `{ page, status }`; array order does. "If your query function depends on a variable, include it in your query key" — keys act as dependencies.

`queryOptions` "just returns whatever you pass into it" at runtime but carries the types, so the same object serves `useQuery`, `useSuspenseQuery`, `useQueries`, `queryClient.query(...)` and `setQueryData(opts.queryKey, …)` ([Query Options](https://tanstack.com/query/latest/docs/framework/react/guides/query-options)). TkDodo recommends structuring keys "from most generic to most specific" with "one Query Key factory per feature" ([Effective React Query Keys](https://tkdodo.eu/blog/effective-react-query-keys), Tier 2).

```ts
// Tested: tsc 5.9.3 --noEmit (strict, noUncheckedIndexedAccess) against @tanstack/react-query 5.107.1 (type-check only)
import { keepPreviousData, queryOptions } from '@tanstack/react-query';
import { getJson } from './http'; // checks res.ok, throws ApiError(status), passes the AbortSignal (see 01 §2)

export type OrderStatus = 'pending' | 'confirmed' | 'cancelled';
export type Order = { id: string; status: OrderStatus; total: number; updatedAt: string };
export type OrderPage = { items: Order[]; nextCursor: string | null };
export type OrderFilters = { status?: OrderStatus; q?: string };

// Key factory: generic -> specific, tenant first, so one prefix can invalidate or clear a whole area.
export const orderKeys = (orgId: string) => {
  const all = ['org', orgId, 'orders'] as const;
  return {
    all,
    lists: () => [...all, 'list'] as const,
    list: (f: OrderFilters) => [...all, 'list', f] as const,
    details: () => [...all, 'detail'] as const,
    detail: (id: string) => [...all, 'detail', id] as const,
  };
};

const toSearch = (f: OrderFilters) => {
  const p = new URLSearchParams();
  if (f.status) p.set('status', f.status);
  if (f.q) p.set('q', f.q);
  return p.toString();
};

export const orderQueries = (orgId: string) => ({
  list: (f: OrderFilters) =>
    queryOptions({
      queryKey: orderKeys(orgId).list(f),
      queryFn: ({ signal }) => getJson<OrderPage>(`/v1/orders?${toSearch(f)}`, signal),
      staleTime: 30_000,
      placeholderData: keepPreviousData, // keep the old list visible while the new filter loads
    }),
  detail: (id: string) =>
    queryOptions({
      queryKey: orderKeys(orgId).detail(id),
      queryFn: ({ signal }) => getJson<Order>(`/v1/orders/${encodeURIComponent(id)}`, signal),
      staleTime: 30_000,
    }),
});
```

What the hierarchy buys: `invalidateQueries({ queryKey: orderKeys(org).all })` hits every list and detail; `…lists()` hits all filter variants of the list; `…detail(id)` hits one record. Keep **infinite** lists under their own segment (for example `[...all, 'infinite', f]`): their data is `{ pages, pageParams }`, so an updater written for `OrderPage` must not match them through a shared prefix ([02 §13](./02-PAGINATION-AND-INFINITE-SCROLLING.md#13-infinite-scrolling)).

### 13.3 Structural sharing, `select`, tracked properties, `placeholderData`

**Docs say** ([Render Optimizations](https://tanstack.com/query/latest/docs/framework/react/guides/render-optimizations); [Important Defaults](https://tanstack.com/query/latest/docs/framework/react/guides/important-defaults)):
- **Structural sharing:** "React Query will keep the original reference if nothing changed in the data. If a subset changed, React Query will keep the unchanged parts and only replace the changed parts." It "only works with JSON-compatible values"; for very large responses "you can disable this feature with the config.structuralSharing flag".
- **Tracked properties:** "React Query will only trigger a re-render if one of the properties returned from useQuery is actually "used"", via a Proxy; object rest destructuring disables it.
- **`select`:** subscribes a component to a slice (`data.length`); it "will only re-run if" the function or the data changed, so give it a stable reference. `select` "is not the appropriate place to throw errors."
- **Referential identity:** the top-level result object is new on every render; `data` is "as stable as possible".
- **`placeholderData: keepPreviousData`** (§13.2) keeps the previous key's data on screen while the new key loads and sets `isPlaceholderData`. The guide: placeholder data lets a query "behave as if it already has data", "but the data is not persisted to the cache", and the query starts "in success state" rather than pending ([Placeholder Query Data](https://tanstack.com/query/latest/docs/framework/react/guides/placeholder-query-data)).

**Recommendation for large data.** Structural sharing walks the whole new response to compare it with the old one. For responses of many thousands of rows that are replaced wholesale, measure with the Profiler ([09](./09-PERFORMANCE-BENCHMARKING.md)) and consider `structuralSharing: false` on that query. Parsing and rendering large data are owned by [04](./04-FRONTEND-RENDERING-OPTIMIZATION.md).

### 13.4 Background refetch triggers

| Trigger | Option | Default | Notes |
|---|---|---|---|
| New observer mounts | `refetchOnMount` | `true` (if stale) | `'always'` ignores staleness |
| Window regains focus | `refetchOnWindowFocus` | `true` (if stale) | Uses `visibilitychange`; `focusManager.setEventListener` replaces the handler |
| Network reconnects | `refetchOnReconnect` | `true` (if stale), unless `networkMode` is `'always'` | — |
| Timer | `refetchInterval` | off | Independent of `staleTime`; pauses in background tabs unless `refetchIntervalInBackground: true` |
| Invalidation | `invalidateQueries` | — | Active queries refetch now; inactive ones on next use (§13.8) |

**Docs say** ([Window Focus Refetching](https://tanstack.com/query/latest/docs/framework/react/guides/window-focus-refetching)): the default focus handler listens to `visibilitychange`; if refetch-on-focus seems broken in development, Chrome DevTools' "Emulate a focused page" suppresses those events. `'always'` values are still blocked by `staleTime: 'static'` ([useQuery reference](https://tanstack.com/query/latest/docs/framework/react/reference/useQuery)).

**Recommendation.** Refetch on focus is the cheapest cross-tab and cross-device freshness mechanism there is (§20). Turning it off globally (as SATURN does) should come with another freshness source for data that others change: a `refetchInterval` on the few live screens, or push invalidation ([06](./06-REALTIME-AND-STREAMING-DATA.md)).

### 13.5 Retries (library behaviour)

**Docs say** ([Query Retries](https://tanstack.com/query/latest/docs/framework/react/guides/query-retries); [Important Defaults](https://tanstack.com/query/latest/docs/framework/react/guides/important-defaults)): failed queries "are silently retried 3 times, with exponential backoff delay before capturing and displaying an error to the UI". The default delay doubles from 1000 ms and does not exceed 30 s: `Math.min(1000 * 2 ** attemptIndex, 30000)`. `retry` may be a number, `true`, `false` or `(failureCount, error) => boolean`, and "failureCount starts at 0 for the first retry attempt". Errors are visible as `failureReason` until the last attempt. On the server retries default to 0. Retries pause in hidden tabs. **Mutations** do not retry by default ([Mutations](https://tanstack.com/query/latest/docs/framework/react/guides/mutations)), and `queryClient.query()` has `retry: false` by default ([QueryClient](https://tanstack.com/query/latest/docs/reference/QueryClient)). What *should* be retried (4xx vs 5xx, idempotency, `Retry-After`) is policy owned by [10](./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md).

### 13.6 Cancellation

**Docs say** ([Query Cancellation](https://tanstack.com/query/latest/docs/framework/react/guides/query-cancellation)): every query function gets an `AbortSignal`. "By default, queries that unmount or become unused before their promises are resolved are not cancelled", and the result is still cached. "However, if you consume the AbortSignal, the Promise will be cancelled (e.g. aborting the fetch) and therefore, also the Query must be cancelled. Cancelling the query will result in its state being reverted to its previous state." `queryClient.cancelQueries(filters)` "Cancels outgoing fetches for queries matching the given filters. Most useful when performing optimistic updates"; with the default `revert: true` the data goes back to its pre-fetch state, and "The returned promise never rejects" ([QueryClient](https://tanstack.com/query/latest/docs/reference/QueryClient)). Abort mechanics and race conditions are owned by [01 §12](./01-DATA-FETCHING-FUNDAMENTALS.md#12-client-side-of-search).

### 13.7 Deduplication

Identical keys in flight share one request inside a `QueryClient`; [01 §8.1](./01-DATA-FETCHING-FUNDAMENTALS.md#81-request-deduplication) documents the mechanism (verified in `query-core` source). Deduplication is not caching: `staleTime` decides whether a *later* request is needed.

### 13.8 Invalidation and writing server responses into the cache

**Docs say** ([Query Invalidation](https://tanstack.com/query/latest/docs/framework/react/guides/query-invalidation); [QueryClient](https://tanstack.com/query/latest/docs/reference/QueryClient)):
- `invalidateQueries` marks matches stale ("This stale state overrides any staleTime configurations") and, if rendered, refetches them in the background. Matching is by key **prefix** by default; `exact: true` and a `predicate` narrow it.
- Which matches refetch: "Unless filters.refetchType is 'none', matching queries are then refetched via QueryClient#refetchQueries, using filters.refetchType if set, otherwise filters.type, otherwise 'active'." The returned promise "resolves once the refetch settles".
- Design stance: "Where other libraries that use normalized caches would attempt to update local queries with the new data either imperatively or via schema inference, TanStack Query gives you the tools to avoid the manual labor that comes with maintaining normalized caches and instead prescribes targeted invalidation, background-refetching and ultimately atomic updates."
- **Updates from mutation responses:** "Instead of refetching any queries for that item and wasting a network call for data we already have", write it with `setQueryData` ([Updates from Mutation Responses](https://tanstack.com/query/latest/docs/framework/react/guides/updates-from-mutation-responses)). Updates "must be performed in an immutable way". `setQueryData` is synchronous; if the updater returns `undefined` "the cache is left untouched and no query is created".

| Tool | Effect | Use after a mutation when |
|---|---|---|
| `setQueryData(key, serverResponse)` | Replace one entry, no request | The response contains the full new entity (detail views) |
| `setQueriesData({ queryKey }, updater)` | Patch every match | You can apply the change locally to lists (optimistic or confirmed) |
| `invalidateQueries({ queryKey })` | Mark stale; refetch active matches | Lists, counts, aggregates the client cannot recompute (sort order, filters, totals) |
| `removeQueries` | Delete from cache | Data that must not be shown again (deleted entity, logout) |
| `resetQueries` | Back to initial state, refetch active | Rare: forms built from query data |

**Infinite queries:** invalidation refetches the stored pages one after another, starting from the first, so cursors stay valid ([02 §11.3](./02-PAGINATION-AND-INFINITE-SCROLLING.md#113-client-side-refetch-interacts-with-this)). Many loaded pages means many requests; `maxPages` bounds it.

### 13.9 Mutations

**Docs say** ([Mutations](https://tanstack.com/query/latest/docs/framework/react/guides/mutations)):
- States: `idle`, `pending`, `error`, `success`; `reset()` clears error/data.
- Callback signatures in current v5: `onMutate(variables, context)`, `onError(error, variables, onMutateResult, context)`, `onSuccess(data, variables, onMutateResult, context)`, `onSettled(data, error, variables, onMutateResult, context)`. "When returning a promise in any of the callback functions it will first be awaited before the next callback is called."
- Callbacks passed to `mutate(vars, { onSuccess… })` run after the `useMutation` ones and "won't run if your component unmounts before the mutation finishes"; for consecutive calls they fire "only once and only if the component is still mounted". **So cache updates and rollbacks belong in `useMutation` options, not in `mutate()` options.**
- `mutateAsync` returns a promise that rejects on error (catch it).
- "If mutations fail because the device is offline, they will be retried in the same order when the device reconnects."

**Version note.** The `context` argument (with `context.client`, the `QueryClient`) is present in the published types of `@tanstack/query-core` 5.89.0 and absent in 5.87.4 (checked by unpacking the npm tarballs; the docs give no version). Older code uses `onError(err, vars, context)` where the third argument is `onMutate`'s return value; that positional argument is unchanged, so old code still compiles. `queryClient.query()` replaces `fetchQuery`/`ensureQueryData`/`prefetchQuery` from 5.102 ([01 §5.3](./01-DATA-FETCHING-FUNDAMENTALS.md#53-data-prefetching-with-tanstack-query-v5)).

### 13.10 Optimistic updates

**Docs say** ([Optimistic Updates](https://tanstack.com/query/latest/docs/framework/react/guides/optimistic-updates)): "React Query provides two ways to optimistically update your UI before a mutation has completed. You can either use the onMutate option to update your cache directly, or leverage the returned variables to update your UI from the useMutation result." On choosing: "If you only have one place where the optimistic result should be shown, using variables and updating the UI directly is the approach that requires less code and is generally easier to reason about. For example, you don't need to handle rollbacks at all. However, if you have multiple places on the screen that would require to know about the update, manipulating the cache directly will take care of this for you automatically."

**Way 1: via variables (no cache writes).** The pending mutation's `variables` are rendered as a provisional row; `useMutationState` exposes pending variables to other components; returning the invalidation promise from `onSettled` keeps the mutation `pending` until the refetched list contains the real row.

```tsx
// Tested: tsc 5.9.3 --noEmit (strict) against @tanstack/react-query 5.107.1 + @types/react 18 (type-check only)
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { getJson, sendJson } from './http';

type Note = { id: string; text: string };
const notesKey = (orderId: string) => ['order-notes', orderId] as const;
const addNoteKey = (orderId: string) => ['add-note', orderId] as const;

export function OrderNotes({ orderId }: { orderId: string }) {
  const queryClient = useQueryClient();
  const notes = useQuery({
    queryKey: notesKey(orderId),
    queryFn: ({ signal }) => getJson<Note[]>(`/v1/orders/${encodeURIComponent(orderId)}/notes`, signal),
  });
  const add = useMutation({
    mutationKey: addNoteKey(orderId),
    mutationFn: (text: string) => sendJson<Note>(`/v1/orders/${encodeURIComponent(orderId)}/notes`, 'POST', { text }),
    // Return the promise: the pending row stays until the refetched list contains the real note.
    onSettled: () => queryClient.invalidateQueries({ queryKey: notesKey(orderId) }),
  });
  // Pending notes from every add-note mutation for this order (also ones started in other components).
  const pending = useMutationState({
    filters: { mutationKey: addNoteKey(orderId), status: 'pending' },
    select: (m) => ({ text: m.state.variables as string, at: m.state.submittedAt }),
  });
  const failedText = add.isError ? add.variables : undefined;

  if (notes.isPending) return <p>Loading notes…</p>;
  if (notes.isError) return <p role="alert">Notes failed to load. <button onClick={() => void notes.refetch()}>Retry</button></p>;
  return (
    <ul>
      {notes.data.map((n) => <li key={n.id}>{n.text}</li>)}
      {pending.map((p) => <li key={`pending-${p.at}`} style={{ opacity: 0.5 }}>{p.text}</li>)}
      {failedText !== undefined && (
        <li role="alert">
          “{failedText}” was not saved. <button onClick={() => add.mutate(failedText)}>Retry</button>
        </li>
      )}
    </ul>
  );
}
```

States handled: first load (`isPending`), load error with a retry, pending rows (one per concurrent mutation, keyed by `submittedAt` as the docs suggest), and a failed save that keeps the text and offers a retry ("variables are not cleared when the mutation errors"). This component shows a full error when `notes` fails even on a background refetch; for lists where stale data is still useful, use the pattern in §13.11. A retried POST can create a duplicate note if the first attempt actually reached the server; idempotency keys are owned by [10](./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md).

**Way 2: via the cache, with rollback.**

```mermaid
sequenceDiagram
  participant UI
  participant RQ as QueryClient cache
  participant API
  UI->>RQ: mutate({ id, status })
  activate RQ
  Note over RQ: onMutate
  RQ->>RQ: cancelQueries(orders) — stop refetches that could overwrite
  RQ->>RQ: remember previous status of this order
  RQ->>RQ: setQueriesData / setQueryData → optimistic status
  RQ-->>UI: re-render with optimistic status
  RQ->>API: POST /orders/:id/status
  alt success
    API-->>RQ: 200 updated order
    RQ->>RQ: onSuccess: setQueryData(detail, server order)
  else error
    API-->>RQ: 4xx / 5xx / network
    RQ->>RQ: onError: revert fields still holding OUR optimistic value
    RQ-->>UI: re-render with previous status + error
  end
  RQ->>RQ: onSettled: if no other status mutation in flight → invalidateQueries(orders)
  RQ->>API: refetch active order queries
  API-->>RQ: server truth
  deactivate RQ
  RQ-->>UI: final state
```

The docs' recipe is: in `onMutate`, `await context.client.cancelQueries(...)` "(so they don't overwrite our optimistic update)", snapshot with `getQueryData`, write with `setQueryData`, return the snapshot; in `onError` restore it; in `onSettled` invalidate. They add: "In most of these failure cases, you can just trigger a refetch for your optimistic queries to revert them to their true server state." The version below changes two things the docs leave to the reader: it rolls back **only values that still hold this mutation's optimistic value** (so a refetch or another mutation that changed the same order meanwhile is not overwritten), and it invalidates only when **no other mutation of the same kind is in flight**, following TkDodo: "since we only want to do an invalidation if there's no other mutation in-flight, we check for 1. That's because when onSettled is invoked, our own mutation is still in progress" ([Concurrent Optimistic Updates](https://tkdodo.eu/blog/concurrent-optimistic-updates-in-react-query), Tier 2). RTK Query added the same guard as `undo({ ifUnchanged: true })` (§15).

```ts
// Tested: tsc 5.9.3 --noEmit against @tanstack/react-query 5.107.1; behaviour run in node 24.19.0 with MutationObserver
// on a real QueryClient: (1) optimistic value in all lists + detail, server value written on success, queries invalidated;
// (2) rollback on error; (3) rollback skips an order a newer write already changed; (4) two concurrent mutations:
// A fails and rolls back only A, B keeps its optimistic value, invalidation waits for the last one; (5) onMutate throwing
// leaves onError with an undefined context and no crash.
import { mutationOptions, useMutation } from '@tanstack/react-query';
import { sendJson } from './http';
import { orderKeys, type Order, type OrderPage, type OrderStatus } from './orders-queries';

type Vars = { id: string; status: OrderStatus };
type Send = (v: Vars) => Promise<Order>;
const defaultSend: Send = ({ id, status }) =>
  sendJson<Order>(`/v1/orders/${encodeURIComponent(id)}/status`, 'POST', { status });

export function setOrderStatusOptions(orgId: string, send: Send = defaultSend) {
  const keys = orderKeys(orgId);
  const mutationKey = [...keys.all, 'set-status'] as const;

  return mutationOptions({
    mutationKey,
    mutationFn: send,

    onMutate: async ({ id, status }: Vars, { client }) => {
      // 1. Stop in-flight refetches of these orders so they cannot overwrite the optimistic value.
      await client.cancelQueries({ queryKey: keys.all });
      // 2. Remember only what this mutation changes: the old status of this one order.
      const previous =
        client.getQueryData<Order>(keys.detail(id))?.status ??
        client.getQueriesData<OrderPage>({ queryKey: keys.lists() })
          .flatMap(([, page]) => page?.items ?? [])
          .find((o) => o.id === id)?.status;
      // 3. Write `to` wherever the order is shown, but only where it still equals `from` (immutably).
      const apply = (from: OrderStatus | undefined, to: OrderStatus) => {
        const matches = (o: Order) => o.id === id && (from === undefined || o.status === from);
        client.setQueriesData<OrderPage>({ queryKey: keys.lists() }, (page) =>
          page && { ...page, items: page.items.map((o) => (matches(o) ? { ...o, status: to } : o)) });
        client.setQueryData<Order>(keys.detail(id), (o) => (o && matches(o) ? { ...o, status: to } : o));
      };
      apply(undefined, status);
      return { previous, apply };
    },

    onError: (_error, { status }, ctx) => {
      // ctx is undefined if onMutate threw. Revert only values still holding OUR optimistic status,
      // so a newer refetch or another mutation's change is not clobbered.
      if (ctx?.previous) ctx.apply(status, ctx.previous);
    },

    onSuccess: (order, _vars, _ctx, { client }) => {
      client.setQueryData(keys.detail(order.id), order); // server truth for the detail view
    },

    onSettled: (_data, _error, _vars, _ctx, { client }) => {
      // Our own mutation still counts here, so 1 means "no other status change is in flight".
      // Returning the promise keeps the mutation pending until the refetch finishes.
      if (client.isMutating({ mutationKey }) === 1) {
        return client.invalidateQueries({ queryKey: keys.all });
      }
    },
  });
}

export const useSetOrderStatus = (orgId: string) => useMutation(setOrderStatusOptions(orgId));
```

Notes on the states:
- **Filtered lists.** Changing an order to `confirmed` inside a `status=pending` list leaves it visible with the new status until the invalidation refetch removes it. That is usually the right UX (no row jumps away under the cursor); remove it in the updater if your product wants otherwise.
- **Not in cache.** If the order is not cached anywhere, `previous` is `undefined`, nothing is written and nothing is rolled back; invalidation still runs.
- **Unmount.** These callbacks are in the mutation options, so they run even if the component unmounts (§13.9).
- **Retry.** None by default for mutations; setting a status is idempotent, so enabling `retry` for network errors would be safe here, unlike a "create" call.

**When not to use optimistic updates.** When the server often rejects the change (validation, stock checks, payment): the UI flickers back and forth. When the server computes the result (totals, assigned numbers, a courier's tracking number): show a pending state and write the response instead. Money and stock movements in an ERP are usually in this group.

### 13.11 URL state feeding the query key

```tsx
// Tested: tsc 5.9.3 --noEmit (strict) against @tanstack/react-query 5.107.1 + react-router-dom 7.18.7 + @types/react 18 (type-check only)
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { orderQueries, type OrderFilters, type OrderStatus } from './orders-queries';

const STATUSES: readonly OrderStatus[] = ['pending', 'confirmed', 'cancelled'];

// URL state -> filters. Unknown values are ignored, never trusted.
function parseFilters(params: URLSearchParams): OrderFilters {
  const raw = params.get('status');
  const status = STATUSES.find((s) => s === raw);
  const q = params.get('q')?.trim() || undefined;
  return { status, q };
}

export function OrdersPage({ orgId }: { orgId: string }) {
  const [params, setParams] = useSearchParams();
  const filters = parseFilters(params); // derived from the URL, not copied into useState
  const orders = useQuery(orderQueries(orgId).list(filters));

  const setStatus = (status: OrderStatus | '') =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (status) next.set('status', status); else next.delete('status');
      next.delete('cursor'); // a new filter starts at the first page
      return next;
    });

  if (orders.isPending) return <p>Loading…</p>;
  // Error with no data at all (first load, or a new filter whose fetch failed): full error state.
  if (orders.isError && orders.data === undefined)
    return <p role="alert">Could not load orders. <button onClick={() => void orders.refetch()}>Retry</button></p>;

  return (
    <section aria-busy={orders.isFetching}>
      <select value={filters.status ?? ''} onChange={(e) => setStatus(e.target.value as OrderStatus | '')}>
        <option value="">All</option>
        {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
      </select>
      {/* Background refetch failed but we still hold data: say so, keep the data. */}
      {orders.isError && <p role="status">Showing data from {new Date(orders.dataUpdatedAt).toLocaleTimeString()}; refresh failed.</p>}
      {orders.isPlaceholderData && <p role="status">Updating…</p>}
      <ul style={{ opacity: orders.isPlaceholderData ? 0.6 : 1 }}>
        {orders.data?.items.map((o) => <li key={o.id}>{o.id} · {o.status} · {o.total}</li>)}
      </ul>
    </section>
  );
}
```

How the states play out: on the first visit `isPending` shows a loader. When the filter changes, `keepPreviousData` keeps the old list (dimmed, `isPlaceholderData`) instead of flashing a loader. If that new fetch fails (after its retries), there is no cached data for the new key and placeholder data is only applied while the query is `pending` (in `query-core@5.107.1`, `createResult` applies it only when the status is `pending`; the [guide](https://tanstack.com/query/latest/docs/framework/react/guides/placeholder-query-data) says placeholder data "is not persisted to the cache"), so `data` is `undefined` and the full error with **Retry** shows. If a background refetch of a list that already has data fails, `status` is `'error'` but `data` is still there, so the list stays with a warning. The query key changes with every keystroke if `q` is bound to an input; debounce it first ([01 §12](./01-DATA-FETCHING-FUNDAMENTALS.md#12-client-side-of-search)).

---

## 14. SWR

**What.** Vercel's React hooks library for data fetching; "The name comes from stale-while-revalidate: it serves cached data first, revalidates in the background, and keeps your UI fast and reactive" ([swr.vercel.app](https://swr.vercel.app/)).

**How it works** ([API](https://swr.vercel.app/docs/api); [Revalidation](https://swr.vercel.app/docs/revalidation); [Performance](https://swr.vercel.app/docs/advanced/performance); [Cache](https://swr.vercel.app/docs/advanced/cache)):
- `useSWR(key, fetcher, options)`; the key is a string, array, function or `null` (`null` disables fetching).
- Defaults: `revalidateOnFocus = true`, `revalidateOnReconnect = true`, `revalidateIfStale = true`, `refreshInterval = 0` (off), `dedupingInterval = 2000` ("dedupe requests with the same key in this time span in milliseconds"), `focusThrottleInterval = 5000`, `shouldRetryOnError = true`, `errorRetryInterval = 5000`.
- Polling "will only happen if the component associated with the hook is on screen"; `refreshWhenHidden` and `refreshWhenOffline` are off by default.
- `useSWRImmutable` (or turning off the three revalidate options): "Once the data is cached, they will never request it again."
- Change detection: "SWR deep compares data changes by default" (via `stable-hash`; customise with `compare`), and only the returned fields you read cause re-renders.
- Cache: a global `Map`-like provider by default; `SWRConfig provider` gives a custom one. The docs warn: "In most cases, you shouldn't directly write to the cache".
- **Mutation** ([Mutation](https://swr.vercel.app/docs/mutation)): bound `mutate` or global `mutate(key, data, options)` with `optimisticData`, `revalidate = true`, `populateCache = true`, `rollbackOnError = true`, `throwOnError = true`. A key-only global `mutate` "will not update the cache or trigger revalidation unless there is a mounted SWR hook using the same key." `useSWRMutation` runs remote mutations manually (`trigger`), with `populateCache = false` by default.

```tsx
// Tested: tsc 5.9.3 --noEmit (strict) against swr 2.5.1 + @types/react 18 (type-check only)
import useSWR from 'swr';
import { getJson, sendJson } from './http';
import type { Order, OrderStatus } from './orders-queries';

const fetcher = (url: string) => getJson<Order>(url);

export function OrderStatusSWR({ id }: { id: string | null }) {
  // A null key disables fetching (conditional fetching).
  const { data, error, isLoading, mutate } = useSWR(id ? `/v1/orders/${encodeURIComponent(id)}` : null, fetcher, {
    dedupingInterval: 2000,  // the default: identical keys within 2 s share one request
    revalidateOnFocus: true, // the default
  });

  async function setStatus(status: OrderStatus) {
    if (!data || !id) return;
    try {
      await mutate(sendJson<Order>(`/v1/orders/${encodeURIComponent(id)}/status`, 'POST', { status }), {
        optimisticData: { ...data, status },
        rollbackOnError: true, // default true
        populateCache: true,   // write the server's response into the cache
        revalidate: false,     // the response is already the new truth
      });
    } catch {
      // throwOnError defaults to true: the cache is already rolled back here; tell the user.
      alert('Status was not saved');
    }
  }

  if (isLoading) return <p>Loading…</p>;
  if (error && !data) return <p role="alert">Failed to load.</p>;
  if (!data) return null;
  return <button onClick={() => void setStatus('confirmed')}>Confirm {data.id} ({data.status})</button>;
}
```

The fetcher above does not receive an `AbortSignal`; SWR's API page lists no built-in abort signal for fetchers **(not verified further)**, so stale responses are handled by SWR's race-condition logic (`onDiscarded`) rather than by aborting. Lists that contain this order are separate keys; update them with a filter-function `mutate` or revalidate them.

**When to use.** Small to medium apps, Next.js projects, teams that want a minimal API (6.9 kB min+gzip in the measurement in §18). **When not to.** Heavy mutation workflows with many related lists (TanStack Query's key-prefix invalidation and mutation tooling are richer), or GraphQL with normalised entities (Apollo/Relay).

---

## 15. RTK Query

**What.** The data-fetching and caching layer of Redux Toolkit. "It's included in the package as a separate set of entry points" ([Redux Toolkit, Getting started](https://redux-toolkit.js.org/introduction/getting-started)).

**How it works.**
- **Cache entries** are keyed by endpoint plus serialised arguments (`queryCacheKey`); identical requests are deduplicated and share data ([Cache behavior](https://redux-toolkit.js.org/rtk-query/usage/cache-behavior)).
- **Lifetime:** subscriptions are reference-counted; when the count reaches zero a timer starts; `keepUnusedDataFor` defaults to **60 seconds** and "is a memory setting. It controls how long unused data stays in the store. It does not decide when data refetches." `retainFor` on `initiate()` keeps one entry longer (useful for router loaders).
- **No normalisation:** "RTK Query deliberately does not implement a cache that would deduplicate identical items across multiple requests"; the same `Todo` appears once per cached query. Consistent tags make invalidation hit all copies.
- **Tags** ([Automated re-fetching](https://redux-toolkit.js.org/rtk-query/usage/automated-refetching)): queries `providesTags`, mutations `invalidatesTags`; tags are a type plus optional id. "If cache data is being invalidated, it will either refetch the providing query (if components are still using that data) or remove the data from the cache."
- **Optimistic updates** ([Manual cache updates](https://redux-toolkit.js.org/rtk-query/usage/manual-cache-updates)): in `onQueryStarted`, dispatch `api.util.updateQueryData(...)` (an Immer recipe), then on failure "roll it back via the .undo property" or "invalidate the cache data via api.util.invalidateTags". With overlapping mutations "it is often simplest and safest to invalidate the tags on error instead". "To avoid applying an old rollback to newer data, call undo({ ifUnchanged: true })", which only reverts if the cached data still has the same reference as right after the optimistic update (present in the 2.16.0 type definitions).

```ts
// Tested: tsc 5.9.3 --noEmit (strict) against @reduxjs/toolkit 2.16.0 + react-redux 9.3.1 (type-check only)
import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react';
import type { Order, OrderPage, OrderStatus } from './orders-queries';

export const ordersApi = createApi({
  reducerPath: 'ordersApi',
  baseQuery: fetchBaseQuery({ baseUrl: '/v1/' }),
  tagTypes: ['Order'],
  keepUnusedDataFor: 60, // seconds; the default is 60
  endpoints: (build) => ({
    getOrders: build.query<OrderPage, { status?: OrderStatus }>({
      query: ({ status }) => ({ url: 'orders', params: status ? { status } : {} }),
      providesTags: (result) =>
        result
          ? [...result.items.map(({ id }) => ({ type: 'Order' as const, id })), { type: 'Order' as const, id: 'LIST' }]
          : [{ type: 'Order' as const, id: 'LIST' }],
    }),
    getOrder: build.query<Order, string>({
      query: (id) => `orders/${encodeURIComponent(id)}`,
      providesTags: (_r, _e, id) => [{ type: 'Order', id }],
    }),
    setOrderStatus: build.mutation<Order, { id: string; status: OrderStatus }>({
      query: ({ id, status }) => ({ url: `orders/${encodeURIComponent(id)}/status`, method: 'POST', body: { status } }),
      invalidatesTags: (_r, _e, { id }) => [{ type: 'Order', id }],
      async onQueryStarted({ id, status }, { dispatch, queryFulfilled }) {
        const patch = dispatch(
          ordersApi.util.updateQueryData('getOrder', id, (draft) => { draft.status = status; }),
        );
        try {
          await queryFulfilled;
        } catch {
          patch.undo({ ifUnchanged: true }); // do not revert data a refetch already replaced
          dispatch(ordersApi.util.invalidateTags([{ type: 'Order', id }]));
        }
      },
    }),
  }),
});

export const { useGetOrdersQuery, useGetOrderQuery, useSetOrderStatusMutation } = ordersApi;
```

Because `getOrders` provides one tag per row, invalidating `{ type: 'Order', id }` refetches every list that contains that order plus its detail, the declarative counterpart of TanStack's prefix invalidation.

**When to use** (the docs' own reasons, [Comparison](https://redux-toolkit.js.org/rtk-query/comparison)): "You already have a Redux app", you want the Redux DevTools history, integration with the Redux ecosystem, or "Your app logic needs to work outside of React". **When not to.** No Redux in the app: it adds Redux, React-Redux and Immer (31.5 kB min+gzip measured in §18; the docs estimate "~9kb for RTK Query and ~2kb for the hooks" if RTK is already present).

---

## 16. Apollo Client

**What.** A GraphQL client whose cache is **normalised**. Current major is 4 (docs include "Migrating to Apollo Client 4.0"; npm 4.3.11).

**How it works** ([Caching overview](https://www.apollographql.com/docs/react/caching/overview); [Configuration](https://www.apollographql.com/docs/react/caching/cache-configuration)):
- Results go into "a local, normalized, in-memory cache". "InMemoryCache stores data as a flat lookup table of objects that can reference each other"; "A single cached object might include fields returned by multiple queries".
- Normalisation: identify objects, give each a cache ID ("By default, an object's cache ID is the concatenation of the object's __typename and id (or _id) fields, separated by a colon (:)"), and replace nested objects with references. Objects without an ID are stored inside their parent.
- `typePolicies` customise per type: `keyFields: ["upc"]` (or several, or nested) changes the cache ID; field policies control reading/merging (pagination helpers such as `relayStylePagination` live here; pagination itself is in [02](./02-PAGINATION-AND-INFINITE-SCROLLING.md)).
- **Fetch policies** ([Queries](https://www.apollographql.com/docs/react/data/queries)): `cache-first` (default; network only if something is missing), `cache-only`, `cache-and-network` ("Provides a fast response while also helping to keep cached data consistent with server data"), `network-only` (result still cached), `no-cache` (not cached, ignores cache updates), `standby`. `nextFetchPolicy` changes the policy after the first request.
- **Optimistic UI** ([Optimistic mutation results](https://www.apollographql.com/docs/react/performance/optimistic-ui)): `optimisticResponse` must include `id` and `__typename`; the cache "stores a separate, optimistic version of the object" without overwriting the canonical one, then removes it and writes the server result. No manual rollback.
- **Garbage collection** ([Garbage collection and eviction](https://www.apollographql.com/docs/react/caching/garbage-collection)): "The gc method removes all objects from the normalized cache that are not reachable" from root objects; `cache.evict()` removes specific objects or fields. There is no automatic timer-based GC like `gcTime` (the RTK comparison table also lists Apollo's auto GC as "no").

```ts
// Tested: tsc 5.9.3 --noEmit (strict) against @apollo/client 4.3.11 + graphql 17.1.0 (type-check only)
import { ApolloClient, HttpLink, InMemoryCache } from '@apollo/client';
import { relayStylePagination } from '@apollo/client/utilities';

export const client = new ApolloClient({
  link: new HttpLink({ uri: '/graphql' }),
  cache: new InMemoryCache({
    typePolicies: {
      Product: { keyFields: ['sku'] },              // cache ID from sku instead of __typename:id
      Order: { keyFields: ['id'] },
      Query: {
        fields: {
          // One cached connection per distinct `status` argument; pages are merged by cursor.
          orders: relayStylePagination(['status']),
        },
      },
    },
  }),
  defaultOptions: { watchQuery: { fetchPolicy: 'cache-and-network', nextFetchPolicy: 'cache-first' } },
});
```

**Why normalisation matters for large data.** Update `Order:42` once (a mutation returning `id`, `__typename` and the changed fields) and every query that references it re-renders, with no invalidation code. The cost: every response is walked and split into records, memory holds one record per entity plus per-field merge logic, and list membership (a new order matching a filter) is *not* updated automatically; that still needs `refetchQueries` or a cache `modify`/`update`. Wrong `keyFields` silently merge different objects.

---

## 17. Relay

**What.** Meta's GraphQL client for React, built around a compiler, fragments colocated with components, and a normalised store ([relay.dev](https://relay.dev/docs/)).

**How it works.**
- **Fragments and colocation** ([Fragments](https://relay.dev/docs/guided-tour/rendering/fragments/)): each component declares the fields it needs in a `graphql` fragment; Relay composes them into one query. `useFragment(fragment, fragmentRef)` reads only that component's data, and "the component is automatically subscribed to updates to the fragment data". The compiler generates types for every fragment.
- **Fetch policies** ([Fetch policies](https://relay.dev/docs/guided-tour/reusing-cached-data/fetch-policies/)): `store-or-network` (default; network only if data is missing or stale), `store-and-network`, `network-only`, `store-only`.
- **Garbage collection and retention** ([Presence of data](https://relay.dev/docs/guided-tour/reusing-cached-data/presence-of-data/)): "Relay runs garbage collection on the local in-memory store by deleting any data that is no longer being referenced by any component in the app." Query components retain their data while mounted; `environment.retain()` keeps data past unmount; a release buffer (`gcReleaseBufferSize`) keeps a configurable number of released queries for back-navigation; `gcScheduler` controls when GC runs.
- **Optimistic updates** ([Mutations](https://relay.dev/docs/guided-tour/updating-data/graphql-mutations/)): `optimisticResponse` or optimistic updaters; "When the mutation succeeds or errors, the optimistic response will be rolled back" and replaced by the server result. Use updaters when "there can be multiple optimistic responses affecting that store value."

**When to use.** Large GraphQL apps with many teams, where colocated fragments and compile-time checks pay off. **When not to.** REST APIs (SATURN), small teams, or projects that cannot adopt the compiler and the server conventions (global IDs, connections).

---

## 18. Server-state libraries compared

| | TanStack Query 5 | SWR 2 | RTK Query 2 | Apollo Client 4 | Relay 21 |
|---|---|---|---|---|---|
| Protocol | Any (you write `queryFn`) | Any (you write the fetcher) | Any; `fetchBaseQuery` included | GraphQL | GraphQL (server conventions expected) |
| Cache model | Per query key; document cache | Per key; `Map`-like provider | Per endpoint + serialised args, in the Redux store | Normalised by `__typename:id` / `keyFields` | Normalised record store with fragment subscriptions |
| Normalisation | No (prescribes targeted invalidation) | No | No (by design) | Yes | Yes |
| Freshness control | `staleTime` (incl. `'static'`), triggers on mount/focus/reconnect/interval | `revalidate*` options, `dedupingInterval`, `refreshInterval` | Refetch options + `keepUnusedDataFor` (memory only) | Fetch policies | Fetch policies, staleness |
| Memory GC | `gcTime` timer after last observer (5 min) | Not documented on the pages read **(unverified)** | `keepUnusedDataFor` timer (60 s) | Reachability `gc()` / `evict()`, manual | Reference-based GC + release buffer |
| Invalidation | Key prefixes, `exact`, `predicate` | `mutate(key)` / filter function | Declarative tags | Automatic per entity; manual for lists | Automatic per record; updaters for connections |
| Mutations | `useMutation`, callbacks with context, `useMutationState`, offline pause/resume | `mutate` options, `useSWRMutation` | Mutation endpoints, `onQueryStarted`, `updateQueryData` | `useMutation`, `update`, `refetchQueries` | `useMutation`, updaters |
| Optimistic updates | Via variables or cache + rollback (§13.10) | `optimisticData` + `rollbackOnError` | `updateQueryData` + `undo({ ifUnchanged })` | `optimisticResponse` (layered, auto-removed) | `optimisticResponse` / optimistic updater (auto rollback) |
| Persistence | Official persisters (sync, async, per-query) | Custom cache provider | Redux persistence tools **(not evaluated)** | Community packages **(not evaluated)** | **(not evaluated)** |
| Devtools | Official devtools + browser extensions ([Devtools](https://tanstack.com/query/latest/docs/framework/react/devtools)) | No official devtools found on the pages read **(unverified)** | Redux DevTools (every request is an action) | Apollo Client Devtools extension for Chrome/Firefox ([Developer tools](https://www.apollographql.com/docs/react/development-testing/developer-tooling)) | Not checked **(unverified)** |
| Size, measured (min+gzip) | 10.3 kB | 6.9 kB | 31.5 kB (incl. Redux, React-Redux, Immer) | 63.5 kB (incl. `graphql` 17, `rxjs`) | 78.0 kB (`react-relay` + `relay-runtime`; plus a build-time compiler) |

**How the sizes were measured.** esbuild 0.28.2, ESM, minified, `NODE_ENV=production`, React externalised, gzip via Node `zlib`, one run, 2026-12-12. Entries imported only the typical surface: TanStack `QueryClient`, `QueryClientProvider`, `useQuery`, `useMutation`, `useQueryClient`, `queryOptions`; SWR `useSWR`, `SWRConfig`, `mutate`, `useSWRMutation`; RTK `createApi`, `fetchBaseQuery`, `configureStore`, react-redux `Provider`; Apollo `ApolloClient`, `InMemoryCache`, `HttpLink`, `gql`, `ApolloProvider`, `useQuery`, `useMutation`; Relay `Environment`, `Network`, `RecordSource`, `Store`, `RelayEnvironmentProvider`, `useLazyLoadQuery`, `useFragment`, `useMutation`; Zustand `create` measured 0.4 kB. Your bundler, imports and shared dependencies change these numbers.

**Recommendation.**
- REST or RPC API, React SPA, many lists and mutations (SATURN): **TanStack Query**.
- Existing Redux app: **RTK Query**.
- Small app or Next.js, few mutations: **SWR**.
- GraphQL with entity-centric UI and many views of the same objects: **Apollo Client**; at large scale with a compiler-friendly team: **Relay**.

---

## 19. Client state: useState, Context, Zustand, Redux Toolkit

| Tool | Re-render scope | Good for | Avoid for |
|---|---|---|---|
| `useState` / `useReducer` | The owning component and its children | Local UI state, form drafts | State many distant components read |
| React Context | **Every** consumer when the provider value changes | Low-frequency values: locale, theme, current org, auth user | High-frequency values (typing, selection of thousands of rows), server data |
| Zustand | Components whose **selected slice** changed | Shared UI state (selection, panels, filters not in the URL), cross-cutting client state | Server data (use the query cache) |
| Redux Toolkit | `useSelector` subscribers whose selection changed | Large apps with complex client logic, time-travel debugging, existing Redux | Small apps; server data unless via RTK Query |
| `useSyncExternalStore` | Subscribers of a non-React store | Integrating browser APIs or existing non-React stores | Replacing `useState` ("When possible, we recommend using built-in React state with useState and useReducer instead", [react.dev](https://react.dev/reference/react/useSyncExternalStore)) |

### React Context: what it costs

**Docs say** ([react.dev, useContext](https://react.dev/reference/react/useContext)): "React automatically re-renders all the children that use a particular context starting from the provider that receives a different value. The previous and the next values are compared with the Object.is comparison. Skipping re-renders with memo does not prevent the children receiving fresh context values." An object or function value created during render changes on every render, so react.dev suggests `useCallback`/`useMemo` for it, adding: "In smaller apps, this is not a problem."

```tsx
// Tested: tsc 5.9.3 --noEmit (strict) + @types/react 18 (type-check only)
// Context for low-frequency values. Value and setter are separate contexts, so components that only
// change the locale do not re-render when it changes.
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

type Locale = 'en' | 'ar';
const LocaleValue = createContext<Locale>('en');
const LocaleSetter = createContext<(l: Locale) => void>(() => {});

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale>('en');
  const dir = useMemo(() => (locale === 'ar' ? 'rtl' : 'ltr'), [locale]);
  return (
    <LocaleSetter.Provider value={setLocale /* stable identity from useState */}>
      <LocaleValue.Provider value={locale}>
        <div dir={dir}>{children}</div>
      </LocaleValue.Provider>
    </LocaleSetter.Provider>
  );
}
export const useLocale = () => useContext(LocaleValue);
export const useSetLocale = () => useContext(LocaleSetter);
```

**When Context is fine.** Values that change rarely, read by many components. **When it is not.** A context holding a large, frequently changing object (a selection set, a form with many fields, server data): every consumer re-renders on every change. Use a store with selectors instead.

### Zustand

**Docs say** ([Introduction](https://zustand.docs.pmnd.rs/learn/getting-started/introduction); [Prevent re-renders with useShallow](https://zustand.docs.pmnd.rs/learn/guides/prevent-rerenders-with-use-shallow); [persist](https://zustand.docs.pmnd.rs/reference/middlewares/persist)): "You can use the hook anywhere, without the need of providers. Select your state and the consuming component will re-render when that state changes." A computed selector re-renders "if the output has changed according to Object.is", so wrap selectors that build new arrays/objects in `useShallow`. The `persist` middleware defaults to `createJSONStorage(() => window.localStorage)`; `partialize` chooses what is written; without storage (e.g. SSR) the store works without persistence.

```ts
// Tested: tsc 5.9.3 --noEmit (strict) against zustand 5.1.0 + @types/react 18 (type-check only)
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { useShallow } from 'zustand/react/shallow';

type Density = 'compact' | 'comfortable';
type UiState = {
  selectedIds: string[];         // client state: which rows are ticked (not persisted)
  density: Density;              // preference: persisted
  toggle: (id: string) => void;
  clearSelection: () => void;
  setDensity: (d: Density) => void;
};

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      selectedIds: [],
      density: 'comfortable',
      toggle: (id) => set((s) => ({
        selectedIds: s.selectedIds.includes(id) ? s.selectedIds.filter((x) => x !== id) : [...s.selectedIds, id],
      })),
      clearSelection: () => set({ selectedIds: [] }),
      setDensity: (density) => set({ density }),
    }),
    {
      name: 'ui-prefs',
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ density: s.density }), // only the preference goes to disk
    },
  ),
);

// Components subscribe to slices; a change elsewhere in the store does not re-render them.
export const useSelectedCount = () => useUiStore((s) => s.selectedIds.length);
export const useSelectionActions = () =>
  useUiStore(useShallow((s) => ({ toggle: s.toggle, clear: s.clearSelection })));
```

`selectedIds.includes` is O(n); for selections of tens of thousands of rows use a `Record<string, true>` or a `Set` (and a custom `storage` if it must be persisted, since JSON drops `Set`). Selection state should also be cleared when the underlying list's filter changes.

### Redux Toolkit

"The Redux Toolkit package is intended to be the standard way to write Redux logic" ([Getting started](https://redux-toolkit.js.org/introduction/getting-started)). For large relational client data the Redux docs recommend keeping "data in a normalized form", one lookup table per type, and note that "Redux Toolkit's createEntityAdapter implements this shape for you as { ids: [], entities: {} }" ([Normalizing state shape](https://redux.js.org/usage/structuring-reducers/normalizing-state-shape)). For *server* data inside Redux, use RTK Query (§15) rather than hand-written thunks plus entity adapters.

---

## 20. Cross-tab and cross-device synchronisation

Each tab has its own `QueryClient`, so a change made in one tab is invisible in another until something refetches. Options, from cheapest:

| Mechanism | Scope | How | Caveats |
|---|---|---|---|
| Refetch on focus | Cross-tab and cross-device | Default in TanStack Query/SWR (§13.4) | Only when the user returns; off in SATURN |
| `refetchInterval` | Cross-device | Polling on chosen screens | Load grows with open tabs; polling design is owned by [06](./06-REALTIME-AND-STREAMING-DATA.md) |
| `BroadcastChannel` invalidation | Same browser, same origin/partition | Tab A posts "keys X changed", tab B invalidates | Not cross-device; message is not received by the sender |
| `storage` event | Same browser, same origin | Write to `localStorage`, other tabs get an event | Fires only in *other* documents; strings only; synchronous storage |
| TanStack `broadcastQueryClient` | Same browser | Syncs query state between tabs | "VERY IMPORTANT: This utility is currently in an experimental stage" ([broadcastQueryClient](https://tanstack.com/query/latest/docs/framework/react/plugins/broadcastQueryClient)); pin the exact version; non-cloneable data fails per query |
| Server push (SSE/WebSocket) → invalidate | Cross-device, cross-user | Server tells clients which keys changed | Infrastructure; owned by [06](./06-REALTIME-AND-STREAMING-DATA.md) |

**Docs say** ([MDN, Broadcast Channel API](https://developer.mozilla.org/en-US/docs/Web/API/Broadcast_Channel_API)): it allows "basic communication between browsing contexts (that is, windows, tabs, frames, or iframes) and workers on the same origin"; more precisely "communication is allowed between browsing contexts using the same storage partition". "Data sent to the channel is serialized using the structured clone algorithm."

```ts
// Tested: node 24.19.0 (global BroadcastChannel) with two @tanstack/query-core 5.107.1 QueryClients:
// publish(['org','o1','orders']) in A marks B's ['org','o1','orders','list',{}] invalidated (prefix match);
// malformed messages from a third channel are ignored. Type-checked with tsc 5.9.3 (strict, DOM lib).
import type { QueryClient, QueryKey } from '@tanstack/react-query';

type InvalidateMsg = { type: 'invalidate'; queryKey: QueryKey };
const isInvalidateMsg = (m: unknown): m is InvalidateMsg =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'invalidate' &&
  Array.isArray((m as { queryKey?: unknown }).queryKey);

export function startCrossTabInvalidation(client: QueryClient, channelName: string) {
  if (typeof BroadcastChannel === 'undefined') return { publish: (_k: QueryKey) => {}, stop: () => {} };
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = (event: MessageEvent<unknown>) => {
    if (isInvalidateMsg(event.data)) void client.invalidateQueries({ queryKey: event.data.queryKey });
  };
  return {
    // The sender does not receive its own message; invalidate locally as usual.
    publish: (queryKey: QueryKey) => channel.postMessage({ type: 'invalidate', queryKey } satisfies InvalidateMsg),
    stop: () => channel.close(),
  };
}
```

**Recommendation.** Send **keys, not data**: each tab refetches with its own permissions, nothing sensitive crosses the channel, and the message stays tiny. Call `publish` from `onSuccess` of mutations, start it once next to the `QueryClient`, `stop()` it on unmount or logout, and include the tenant in the channel name or the keys so a tab of another org ignores it.

---

## 21. Quick reference

| Situation | Do this |
|---|---|
| Hashed static assets | `public, max-age=31536000, immutable` (§2.8) |
| SPA HTML shell | `no-cache` + ETag (§2.8) |
| Authenticated JSON that is large and usually unchanged | `private, no-cache` + version-derived ETag → `304` (§2.5) |
| Secrets, tokens, PII exports | `no-store`; never in Cache Storage or persisters (§3.4, §3.5) |
| Public data many users read | CDN with `s-maxage` + `stale-while-revalidate` + tag purge (§4, §7) |
| Expensive server computation | Redis cache-aside + coalescing + jittered TTL + negative cache (§5.4, §10) |
| Hot key with costly rebuild | Soft/hard TTL serving stale, or XFetch, plus a rebuild lock (§10) |
| Multi-tenant cache keys | Tenant first in every key: Redis, query keys, persister keys (§9) |
| After a mutation | `setQueryData` with the response for details; `invalidateQueries` for lists (§13.8) |
| Optimistic UI, one place | Render `variables` while pending (§13.10) |
| Optimistic UI, many places | Cache write in `onMutate`, guarded rollback, invalidate when last mutation settles (§13.10) |
| Filters, sort, page | URL search params → query key (§13.11) |
| Selection, panels | Zustand with selectors / local state (§19) |
| Locale, theme, current org | Context, split value/setter (§19) |
| Offline-capable reload | IndexedDB persister with an allow-list, per-user key, `buster` (§3.4) |
| Other tabs must see my change | `BroadcastChannel` invalidation by key (§20) |

---

## 22. SATURN notes

A short reading of SATURN's current choices against this document. The architecture-level mapping is owned by [08](./08-PRODUCTION-ARCHITECTURE.md); nothing here was changed.

- **Static and HTML headers match MDN's patterns.** `/assets/*` gets `public, max-age=31536000, immutable` with `Vary: accept-encoding`; the HTML shell gets `no-cache` (`apps/api/src/web-console.ts`). This is the cache-busting pattern of §2.8.
- **`/v1/` defaults to `no-store`.** Safe for business data and personal data (customers, phones, addresses). It also means no API response is ever revalidated with a `304`. **Recommendation:** keep `no-store` as the default; for large reference endpoints that are re-read often (governorates, categories, warehouse lists) consider `private, no-cache` with a version-derived ETag (§2.5), route by route, and measure before and after ([09](./09-PERFORMANCE-BENCHMARKING.md)).
- **`QueryClient` defaults** (`staleTime: 30_000`, no refetch on focus, one retry that skips 4xx). Turning focus refetch off removes the cheapest cross-tab freshness signal (§13.4, §20). **Recommendation:** per-key `staleTime` via `setQueryDefaults` (long for reference data, short for queues), and either re-enable focus refetch for operational screens or add `BroadcastChannel` invalidation (§20) so a status change in one tab shows in another.
- **Query keys.** If any key lacks the organisation id and a user can switch organisations without a full reload, cached data of the previous organisation can show. Put the org in the key root or `clear()` the cache on switch (§9) **(not audited in SATURN's code for this document)**.
- **Redis** is used for sessions, rate limiting and stock locks. If it is later used as a read cache, give the cache its own instance or protect those keys from eviction (§5.3), and use tenant-prefixed keys (§5.4).
- **Persistence.** SATURN persists only locale, sidebar state and the session in `localStorage`. A query-cache persister, if added, should follow the allow-list in §3.4; customer and order data should stay out of it.

---

## 23. Code that was executed

| Snippet | How | Result |
|---|---|---|
| `singleflight` (§10.1) | Node 24.19.0, type stripping | 100 concurrent → 1 load; sync throw → rejection for all callers, not remembered; async error shared once, then forgotten |
| `LruTtlCache` (§5.1) | Node 24.19.0 | LRU eviction order; expiry at exactly `ttl`; invalid size rejected |
| `createCacheAside` (§5.4) | Node 24.19.0 + ioredis-mock 9.0.0 (ioredis 6.1.1 types) and ioredis-mock 8.13.1 (ioredis 5.11.1 types) | 50 concurrent misses → 1 DB read; tenant isolation; TTL within ±10% (54–66 s for 60 s); negative TTL 4–6 s; DEL; version bump defeats a late writer; fail-open on Redis error |
| `createSwrCache` (§10.4) | Node 24.19.0 | Fresh / stale (one background refresh for two stale reads) / failed refresh keeps stale / past hard TTL the error surfaces |
| `xfetch` (§10.3) | Node 24.19.0, 20 000 trials per point | P(early) 0.050 / 0.365 / 0.908 vs theory 0.050 / 0.368 / 0.905 (values vary slightly per run) |
| `withRebuildLock` (§10.2) | Node 24.19.0 + ioredis-mock (Lua `EVAL`) | One runner of two; released; never deletes another holder's lock |
| `sendJsonConditional` (§2.5) | Fastify 5.12.9 `inject()` | 200 → 304 (empty body, same headers) → 200 after change; weak/list/`*` matching |
| `setOrderStatusOptions` (§13.10) | Node 24.19.0, `MutationObserver` on a real `QueryClient` (5.107.1) | 5 scenarios pass (success, rollback, guarded rollback, concurrent, throwing `onMutate`) |
| `startCrossTabInvalidation` (§20) | Node 24.19.0 `BroadcastChannel` + two `QueryClient`s | Prefix invalidation across "tabs"; malformed messages ignored |
| All TS/TSX blocks (TanStack, persister, SWR, RTK Query, Apollo, Zustand, Context, router page) | `tsc 5.9.3 --noEmit`, strict + `noUncheckedIndexedAccess`; react-query 5.107.1, swr 2.5.1, @reduxjs/toolkit 2.16.0, @apollo/client 4.3.11, zustand 5.1.0, react-router-dom 7.18.7, @types/react 18.3 | Pass (type-check only; not rendered in a browser) |
| Service Worker (§3.5) | `tsc --noEmit` with `lib: ["ES2022","WebWorker"]` | Pass (type-check only; not run in a browser) |
| Library sizes (§18) | esbuild 0.28.2 bundle + gzip | Numbers in §18 |

---

## 24. Related documents

- [`./01-DATA-FETCHING-FUNDAMENTALS.md`](./01-DATA-FETCHING-FUNDAMENTALS.md): request lifecycle, Fetch API, prefetching with `queryClient.query()` ([§5.3](./01-DATA-FETCHING-FUNDAMENTALS.md#53-data-prefetching-with-tanstack-query-v5)), request deduplication and coalescing ([§8](./01-DATA-FETCHING-FUNDAMENTALS.md#8-deduplication-coalescing-and-batching)), `enabled`/`skipToken` ([§7](./01-DATA-FETCHING-FUNDAMENTALS.md#7-conditional-and-dependent-queries)), cancellation and search-as-you-type ([§12](./01-DATA-FETCHING-FUNDAMENTALS.md#12-client-side-of-search)).
- [`./02-PAGINATION-AND-INFINITE-SCROLLING.md`](./02-PAGINATION-AND-INFINITE-SCROLLING.md): cursors, keyset, `useInfiniteQuery`, how infinite queries refetch ([§11.3](./02-PAGINATION-AND-INFINITE-SCROLLING.md#113-client-side-refetch-interacts-with-this)).
- [`./04-FRONTEND-RENDERING-OPTIMIZATION.md`](./04-FRONTEND-RENDERING-OPTIMIZATION.md): rendering large lists, memoisation, IndexedDB as a client dataset store, Web Workers, loading/skeleton UI.
- [`./05-BACKEND-AND-DATABASE-OPTIMIZATION.md`](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md): query tuning, materialized views, read replicas, compression, server-side rate limiting.
- [`./06-REALTIME-AND-STREAMING-DATA.md`](./06-REALTIME-AND-STREAMING-DATA.md): polling, SSE/WebSockets, CDC and pub/sub for event-driven invalidation, real-time cache sync.
- [`./07-TOOLS-AND-TECHNOLOGY-COMPARISON.md`](./07-TOOLS-AND-TECHNOLOGY-COMPARISON.md): tool-by-tool comparison (caches, data libraries, state managers).
- [`./08-PRODUCTION-ARCHITECTURE.md`](./08-PRODUCTION-ARCHITECTURE.md): how these layers fit the reference e-commerce admin and SATURN.
- [`./09-PERFORMANCE-BENCHMARKING.md`](./09-PERFORMANCE-BENCHMARKING.md): cache hit ratio, TTFB, payload and render measurements.
- [`./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md`](./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md): retry/backoff policy, circuit breakers, idempotency keys, offline support, error and partial states.
- [`./RESEARCH_PLAN.md`](./RESEARCH_PLAN.md): topic ownership and glossary.

---

## 25. Sources

Only pages fetched while writing this document (with `curl`, text extracted locally). Access date for all: 2026-12-12.

### Tier 1: official documentation and specifications

**IETF RFCs**
- https://www.rfc-editor.org/rfc/rfc9111.html (HTTP Caching)
- https://www.rfc-editor.org/rfc/rfc9110.html (HTTP Semantics: validators, conditional requests, 304)
- https://www.rfc-editor.org/rfc/rfc5861.html (stale-while-revalidate, stale-if-error)
- https://www.rfc-editor.org/rfc/rfc8246.html (immutable)
- https://www.rfc-editor.org/rfc/rfc9213.html (Targeted Cache-Control, CDN-Cache-Control)

**MDN**
- https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching
- https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cache-Control
- https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/ETag
- https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Vary
- https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Last-Modified
- https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Conditional_requests
- https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/304
- https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API
- https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers
- https://developer.mozilla.org/en-US/docs/Web/API/Cache
- https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API
- https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria
- https://developer.mozilla.org/en-US/docs/Web/API/Window/localStorage
- https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage
- https://developer.mozilla.org/en-US/docs/Web/API/Web_Storage_API/Using_the_Web_Storage_API
- https://developer.mozilla.org/en-US/docs/Web/API/Window/storage_event
- https://developer.mozilla.org/en-US/docs/Web/API/Broadcast_Channel_API
- https://developer.mozilla.org/en-US/docs/Web/Privacy/Guides/State_Partitioning

**web.dev and Chrome for Developers**
- https://web.dev/articles/stale-while-revalidate
- https://web.dev/articles/http-cache
- https://web.dev/articles/storage-for-the-web
- https://web.dev/learn/pwa/caching
- https://web.dev/articles/offline-cookbook
- https://developer.chrome.com/blog/http-cache-partitioning
- https://developer.chrome.com/docs/workbox/modules/workbox-strategies
- https://developer.chrome.com/docs/workbox/caching-strategies-overview
- https://developer.chrome.com/docs/workbox/modules/workbox-expiration

**TanStack Query**
- https://tanstack.com/query/latest/docs/framework/react/guides/important-defaults
- https://tanstack.com/query/latest/docs/framework/react/guides/caching
- https://tanstack.com/query/latest/docs/framework/react/guides/query-keys
- https://tanstack.com/query/latest/docs/framework/react/guides/query-options
- https://tanstack.com/query/latest/docs/framework/react/guides/query-invalidation
- https://tanstack.com/query/latest/docs/framework/react/guides/mutations
- https://tanstack.com/query/latest/docs/framework/react/guides/optimistic-updates
- https://tanstack.com/query/latest/docs/framework/react/guides/updates-from-mutation-responses
- https://tanstack.com/query/latest/docs/framework/react/guides/render-optimizations
- https://tanstack.com/query/latest/docs/framework/react/guides/window-focus-refetching
- https://tanstack.com/query/latest/docs/framework/react/guides/query-retries
- https://tanstack.com/query/latest/docs/framework/react/guides/query-cancellation
- https://tanstack.com/query/latest/docs/framework/react/guides/network-mode
- https://tanstack.com/query/latest/docs/framework/react/guides/placeholder-query-data
- https://tanstack.com/query/latest/docs/framework/react/reference/useQuery
- https://tanstack.com/query/latest/docs/reference/QueryClient
- https://tanstack.com/query/latest/docs/framework/react/plugins/persistQueryClient
- https://tanstack.com/query/latest/docs/framework/react/plugins/createAsyncStoragePersister
- https://tanstack.com/query/latest/docs/framework/react/plugins/createSyncStoragePersister
- https://tanstack.com/query/latest/docs/framework/react/plugins/createPersister
- https://tanstack.com/query/latest/docs/framework/react/plugins/broadcastQueryClient
- https://tanstack.com/query/latest/docs/framework/react/devtools

**SWR**
- https://swr.vercel.app/
- https://swr.vercel.app/docs/getting-started
- https://swr.vercel.app/docs/api
- https://swr.vercel.app/docs/mutation
- https://swr.vercel.app/docs/revalidation
- https://swr.vercel.app/docs/advanced/performance
- https://swr.vercel.app/docs/advanced/cache

**Redux Toolkit / Redux**
- https://redux-toolkit.js.org/introduction/getting-started
- https://redux-toolkit.js.org/rtk-query/overview
- https://redux-toolkit.js.org/rtk-query/usage/cache-behavior
- https://redux-toolkit.js.org/rtk-query/usage/automated-refetching
- https://redux-toolkit.js.org/rtk-query/usage/manual-cache-updates
- https://redux-toolkit.js.org/rtk-query/comparison
- https://redux.js.org/usage/structuring-reducers/normalizing-state-shape

**Apollo Client**
- https://www.apollographql.com/docs/react/caching/overview
- https://www.apollographql.com/docs/react/caching/cache-configuration
- https://www.apollographql.com/docs/react/data/queries
- https://www.apollographql.com/docs/react/performance/optimistic-ui
- https://www.apollographql.com/docs/react/caching/garbage-collection
- https://www.apollographql.com/docs/react/development-testing/developer-tooling

**Relay**
- https://relay.dev/docs/
- https://relay.dev/docs/guided-tour/reusing-cached-data/
- https://relay.dev/docs/guided-tour/reusing-cached-data/presence-of-data/
- https://relay.dev/docs/guided-tour/reusing-cached-data/fetch-policies/
- https://relay.dev/docs/guided-tour/rendering/fragments/
- https://relay.dev/docs/guided-tour/updating-data/graphql-mutations/

**Zustand**
- https://zustand.docs.pmnd.rs/learn/getting-started/introduction
- https://zustand.docs.pmnd.rs/learn/guides/prevent-rerenders-with-use-shallow
- https://zustand.docs.pmnd.rs/reference/middlewares/persist

**React**
- https://react.dev/reference/react/useContext
- https://react.dev/reference/react/useSyncExternalStore
- https://react.dev/learn/choosing-the-state-structure
- https://react.dev/learn/passing-data-deeply-with-context
- https://react.dev/learn/scaling-up-with-reducer-and-context

**Redis**
- https://redis.io/docs/latest/develop/reference/eviction/
- https://redis.io/docs/latest/develop/reference/client-side-caching/
- https://redis.io/docs/latest/develop/clients/client-side-caching/
- https://redis.io/docs/latest/commands/set/
- https://redis.io/docs/latest/commands/expire/
- https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/
- https://redis.io/solutions/caching/
- https://redis.io/tutorials/howtos/solutions/microservices/caching/

**PostgreSQL, nginx, CDNs, Fastify (vendor docs)**
- https://www.postgresql.org/docs/current/runtime-config-resource.html
- https://www.postgresql.org/docs/current/rules-materializedviews.html
- https://nginx.org/en/docs/http/ngx_http_proxy_module.html
- https://www.fastly.com/documentation/guides/full-site-delivery/purging/working-with-surrogate-keys/
- https://developers.cloudflare.com/cache/how-to/purge-cache/purge-by-tags/
- https://developers.cloudflare.com/cache/how-to/cache-keys/
- https://developers.cloudflare.com/cache/concepts/revalidation/
- https://github.com/fastify/fastify-etag
- https://github.com/fastify/fastify-caching

**Package registry and source (version and behaviour checks)**
- `npm view` for every library in the versions table; `npm pack` of `@tanstack/query-core` 5.87.4, 5.89.0, 5.90.x, 5.91.0, 5.95.0 to date the mutation `context` argument.
- Source read in `node_modules`: `@tanstack/query-core@5.107.1` (`hydration.js`, `queryCache.js`, `queryClient.js`), `@tanstack/react-query-persist-client@5.107.1` (`PersistQueryClientProvider.js`), `@reduxjs/toolkit@2.16.0` type definitions (`undo({ ifUnchanged })`).

### Tier 2: engineering and maintainer docs
- https://www.vldb.org/pvldb/vol8/p886-vattani.pdf (Vattani, Chierichetti, Lowenstein, "Optimal Probabilistic Cache Stampede Prevention", PVLDB 8(8), 2015)
- https://aws.amazon.com/builders-library/caching-challenges-and-strategies/ (AWS Builders' Library)
- https://tkdodo.eu/blog/effective-react-query-keys
- https://tkdodo.eu/blog/react-query-as-a-state-manager
- https://tkdodo.eu/blog/concurrent-optimistic-updates-in-react-query
- https://tkdodo.eu/blog/automatic-query-invalidation-after-mutations
- https://tkdodo.eu/blog/the-query-options-api

### Tier 3: community
- None.

---

## 26. Open questions / unverified

1. **Safari and `stale-while-revalidate` / cache partitioning.** web.dev gives Chrome 75 and Firefox 68 for `stale-while-revalidate`; Safari's support and Safari's HTTP-cache partitioning were not checked.
2. **CORS and `ETag` visibility.** The claim that cross-origin JavaScript needs `Access-Control-Expose-Headers` to read `ETag` (§2.5) was not checked against the Fetch spec here.
3. **SWR fetcher abort signal and GC.** No built-in abort signal or memory GC for SWR's cache was found on the pages read; not confirmed against SWR's source.
4. **Devtools for SWR and Relay**, persistence options for RTK Query/Apollo/Relay: not evaluated.
5. **Redis client-side caching in Node clients** (ioredis 5/6, node-redis): support and API not verified (§5.5).
6. **Redis Cluster hash tags, `KEYS` vs `SCAN` guidance** (§9): stated from general knowledge, not from a page fetched for this document.
7. **CDN purge latency and API limits** (§4) vary by vendor and plan; not verified.
8. **GC cost of large in-process caches** in Node (§5.1) is stated as a risk, not measured.
9. **`setQueryDefaults` applying to hydrated queries** and **`PersistQueryClientProvider` restoring once per mount** are verified in the 5.107.1 source, not in the guides; if the docs later say otherwise, the docs win.
10. **Mutation `context` argument version (5.89.0).** Derived from published type definitions; no changelog entry was read.
11. **Library sizes (§18)** are one esbuild measurement of chosen entry points, not a vendor figure. The RTK docs' own estimate ("~9kb for RTK Query and ~2kb for the hooks" on top of RTK) measures a different thing.
12. **Apollo GC page wording.** The Apollo 4.x docs page still says "Apollo Client 3 enables you to selectively remove cached data"; the behaviour was assumed unchanged in 4.x.
13. **Service Worker example** was type-checked only, not run in a browser; update/skip-waiting UX was not covered.
