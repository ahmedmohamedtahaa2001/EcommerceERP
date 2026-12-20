# Research Plan — Large-Scale Data Fetching

Owner: Orchestrator. Status is tracked in [PROGRESS.md](PROGRESS.md).
Started 2026-12-12.

## 1. Goal

A permanent, verified reference on handling large data in web apps, for a full-stack developer: fetching, pagination, caching, state, rendering, backend, databases, real-time, streaming, tools, architecture, measurement and anti-patterns.
Primary stack: React + TypeScript + TanStack Query/Table/Virtual + Node.js + PostgreSQL + Redis.

## 2. Source hierarchy

1. **Tier 1, official docs:** react.dev, MDN, tanstack.com, nodejs.org, postgresql.org, dev.mysql.com, mongodb.com/docs, redis.io/docs, apollographql.com, relay.dev, swr.vercel.app, nextjs.org, web.dev, opentelemetry.io, grafana.com/docs, prometheus.io; IETF RFCs and WHATWG/W3C specs; vendor docs of each tool (k6, BullMQ, Meilisearch…).
2. **Tier 2, engineering docs:** maintainer blogs (e.g. TkDodo for TanStack Query), vendor architecture articles (AWS Builders' Library), conference talks, RFCs.
3. **Tier 3, community:** Stack Overflow, GitHub discussions, articles. These are supplemental only and never override Tier 1 without a stated reason.

Rules: cite only pages that were actually fetched. Never invent URLs, benchmark numbers or API behaviour. Mark unverified statements with **(unverified)**. Separate *fact* (what the docs say) from *recommendation* (engineering judgement).

## 3. Topic ownership (every item of directive Parts 4–9 → exactly one owner doc)

Other docs may mention a topic in one sentence and link to its owner. They do not re-explain it.

| Doc | Owns |
|---|---|
| **01 Fundamentals** | 4A all: CSR, SSR, SSG, ISR, streaming SSR, progressive/lazy/eager/on-demand loading, prefetching, preloading, parallel, sequential (waterfalls), conditional, dependent queries, batch fetching, request deduplication, request coalescing, data streaming (concept only → 06), incremental delivery (`@defer`/`@stream` concept), partial data fetching. The request lifecycle. Fetch API basics. 4F client side of search: debouncing, throttling, AbortController, request cancellation, search-as-you-type, autocomplete, race conditions. |
| **02 Pagination** | 4B all: offset, page-based, cursor, keyset/seek, Relay connections, infinite scrolling, Load More, virtual pagination, hybrid. SQL implementations (PostgreSQL, MySQL), MongoDB range pagination, REST and GraphQL API shapes, `useInfiniteQuery`, total counts (exact vs estimated), consistency under inserts and deletes, index requirements for keyset, deep-OFFSET cost. |
| **03 Caching & State** | 4C all: browser HTTP cache, memory cache, LocalStorage, SessionStorage, IndexedDB *as a cache/persister*, Service Workers, CDN, reverse proxy, API gateway, backend cache, DB cache (buffer cache, mat-view as cache → link 05), Redis caching patterns, Cache-Control, ETag, Last-Modified, conditional requests, stale-while-revalidate, TTL, invalidation, warming, partitioning (HTTP cache partitioning + keyspace), stampede prevention, consistency. 4D all: server/client/URL/persistent/derived state; TanStack Query, SWR, RTK Query, Apollo Client, Relay, Zustand, Redux Toolkit, React Context; query caching, mutations, optimistic updates, background refetch, retries (client library behaviour; general policy → 10), cancellation in libs, dedup, invalidation, synchronization. |
| **04 Frontend Rendering** | 4E all: virtualization/windowing (list, infinite, table, row, column), DOM recycling, React.memo, useMemo, useCallback, React Compiler status, component splitting, code splitting, `lazy`, concurrent rendering, Suspense, useDeferredValue, useTransition, Web Workers, OffscreenCanvas, `content-visibility`. Libraries: TanStack Virtual, React Virtuoso, react-window, AG Grid, TanStack Table (rendering side). 4J client side: Web Workers for heavy processing, IndexedDB for large client datasets, memory management, large JSON parsing cost on the main thread. 4F client-side search/filter/sort of large in-memory data. UI states: loading/skeleton, empty, partial data, error boundaries (UI mechanics; retry policy → 10). |
| **05 Backend & DB** | 4G: REST, GraphQL (N+1, DataLoader, field selection, persisted queries, query cost), API batching, aggregation/BFF, compression (gzip/brotli/zstd), payload minimization, sparse fieldsets, rate limiting (server side), request throttling, connection pooling, background jobs, queue-based processing (BullMQ), HTTP/1.1 vs HTTP/2 vs HTTP/3. 4H all: indexing (B-tree, composite, covering/INCLUDE, partial, expression, GIN/BRIN), EXPLAIN/EXPLAIN ANALYZE, query optimization, partitioning, sharding, read replicas, materialized views, denormalization, pooling (PgBouncer), batch queries, bulk ops (COPY, multi-row insert), JOIN optimization, avoiding `SELECT *`, pagination optimization (link 02). PostgreSQL, MySQL, MongoDB, Redis. 4F server side: server filtering, sorting, multi-column sort, full-text search (Postgres FTS, trigram), faceted search, search indexing, Elasticsearch/OpenSearch/Meilisearch/Typesense (concepts; comparison → 07). |
| **06 Real-time & Streaming** | 4I all: polling (short/long), SSE, WebSockets, GraphQL subscriptions, CDC (Postgres logical decoding, Debezium), event-driven architecture, message queues/pub-sub (Redis Pub/Sub, Streams), real-time cache sync, live queries, reconnection, backpressure. 4G streaming APIs. 4J: streaming JSON parsing, NDJSON, chunked transfer, HTTP streaming (fetch + ReadableStream), progressive rendering of streamed data, file streaming, CSV processing, large JSON, stream compression, binary serialization (Protocol Buffers, Apache Arrow, Parquet), background and distributed processing of large datasets. |
| **07 Tools Comparison** | Part 5: the 11 categories. For each tool: problem solved, mechanism, ideal use, when NOT to use, performance, learning curve, production suitability, alternatives. |
| **08 Production Architecture** | Part 6: e-commerce admin dashboard (1M orders, 500k customers, 100k products, 10k categories), Phases 1–5, illustrative vs integrated code. **Part 8: decision framework** (small/medium/large/extreme datasets, decision trees). Short "how this maps to SATURN" section (read-only reading of `saturn/`). |
| **09 Benchmarking** | Part 7: all metrics (TTFB, FCP, LCP, INP, TBT, TTI status, API/DB time, payload, memory, CPU, render time, cache hit ratio, RPS, throughput, P50/P95/P99), tools (DevTools, Lighthouse, React Profiler, web-vitals, Postman, k6, JMeter, Grafana, Prometheus, OpenTelemetry), scenarios, methodology, interpretation. No invented numbers. |
| **10 Anti-patterns & Best Practices** | Part 9: ≥25 anti-patterns (wrong approach, why it fails, alternative, code). **4K all**: retries, exponential backoff, jitter, circuit breakers, timeouts, cancellation policy, partial failures, graceful degradation, offline support, network interruption, duplicate-request prevention, idempotency (keys), rate-limit handling, Retry-After, error boundaries (policy), loading/empty/partial states (policy). Best-practice checklist. |
| **README** | Overview, index, key concepts, architecture overview (Mermaid), quick reference, beginner→advanced roadmap, sequence, official links. |

### Exact file names (use these in every cross-link)

`01-DATA-FETCHING-FUNDAMENTALS.md` · `02-PAGINATION-AND-INFINITE-SCROLLING.md` · `03-CACHING-AND-STATE-MANAGEMENT.md` · `04-FRONTEND-RENDERING-OPTIMIZATION.md` · `05-BACKEND-AND-DATABASE-OPTIMIZATION.md` · `06-REALTIME-AND-STREAMING-DATA.md` · `07-TOOLS-AND-TECHNOLOGY-COMPARISON.md` · `08-PRODUCTION-ARCHITECTURE.md` · `09-PERFORMANCE-BENCHMARKING.md` · `10-ANTI-PATTERNS-AND-BEST-PRACTICES.md` · `README.md`

### Mapping check (quality gate for Batch 0)

Part 4 A→01; B→02; C,D→03; E→04; F→01 (client) / 04 (in-memory) / 05 (server, engines); G→05 (streaming APIs→06); H→05; I→06; J→06 (Workers/IndexedDB→04); K→10. Part 5→07. Part 6→08. Part 7→09. Part 8→08. Part 9→10. Part 10 README→README. **Every item has an owner.**

## 4. Shared terminology (all documents use these meanings)

| Term | Meaning used here |
|---|---|
| **Server state** | Data owned by the server, cached on the client. It can go stale and is shared. Managed by TanStack Query/SWR/RTK Query/Apollo/Relay. |
| **Client state** | UI-only data the client owns (open panels, selection, draft form). Managed by useState/Zustand/Redux/Context. |
| **URL state** | State in the URL (filters, sort, page/cursor). It can be shared and bookmarked. |
| **Derived state** | Computed from other state. It is not stored. |
| **Offset pagination** | `LIMIT n OFFSET k`. The page index is turned into an offset. |
| **Keyset (seek) pagination** | The SQL technique: `WHERE (sort_col, id) < (:last_sort, :last_id) ORDER BY sort_col DESC, id DESC LIMIT n`. |
| **Cursor pagination** | The API contract: the client gets an opaque token for "where to continue". Often it encodes keyset values. Cursor = API level, keyset = query level. |
| **Deduplication** | Several identical requests in flight share one network call (same key). |
| **Coalescing / batching** | Several *different* requests are combined into one call (e.g. DataLoader `load(id)` → one `WHERE id = ANY(...)`). |
| **Virtualization / windowing** | Synonyms: render only the rows in (or near) the viewport. |
| **staleTime / gcTime** | TanStack Query v5 names (`gcTime` was `cacheTime` before v5). Stale = may refetch. gc = evicted from memory after being unused. |
| **Fresh / stale / revalidate** | HTTP and SWR sense: fresh can be served without checking; stale needs revalidation (conditional request) unless the SWR window allows serving it. |
| **Idempotent** | Repeating the request has the same effect as doing it once (RFC 9110 §9.2.2). |
| **Backpressure** | A consumer signals a producer to slow down when it can't keep up. |
| **P50/P95/P99** | Latency percentiles of a measured sample. They are never averaged across samples. |

Version baseline (verify in each doc, and state if newer): React 19 (SATURN runs 18.3), TanStack Query v5, TanStack Table v8, TanStack Virtual v3, Next.js (current major, App Router), Node.js current LTS, PostgreSQL 17/18, Redis 7/8, MongoDB 8.

## 5. Document template

Every research document has:
1. Title, one-paragraph scope, "Last verified: 2026-12-12", versions covered.
2. Table of contents.
3. Per technique: **What** → **How it works** (mechanism) → **When to use** / **When not to** → **Trade-offs & limitations** → **Example** (labelled *illustrative* or *tested*) → sources inline.
4. Comparison tables and Mermaid diagrams where they help.
5. "Related documents" with relative links to sibling docs (`./0X-NAME.md#anchor`).
6. "Sources" section, grouped by tier, with only URLs actually consulted.
7. "Open questions / unverified" section (may be empty).

Code labels: `// Illustrative` (not executed) or `// Tested: <how>` (actually executed). Default is illustrative.

## 6. Review rubric (Part 12 Step 7)

Scored 0–5 by an independent reviewer (never the author): technical accuracy, research completeness, source authority, code correctness, practical applicability, clarity, architecture consistency.
**Pass:** every criterion ≥4, no unresolved critical error, all owned topics covered, sources verified. Up to 3 fix cycles. Then escalate, and record the exception in [QUALITY_REVIEW.md](QUALITY_REVIEW.md).

## 7. Batches and dependencies

```mermaid
flowchart LR
  B0[Batch 0 plan] --> B1[Batch 1: 01, 02]
  B1 --> B2[Batch 2: 03, 04]
  B2 --> B3[Batch 3: 05, 06]
  B3 --> B4[Batch 4: 07, 08]
  B4 --> B5[Batch 5: 09, 10]
  B5 --> B6[Batch 6: README + final review]
```

Inside each batch the two documents are written in parallel, because they have no dependency on each other. 07, 08 and 10 depend on the earlier docs, so their authors get short summaries of them. 08 needs 01–06; 10 needs 01–09.

## 8. Code verification

- SQL in 02/05: executed on **PGlite** (PostgreSQL compiled to WASM, `@electric-sql/pglite`) in the session scratchpad, seeded with synthetic data. Docker was not running, and there is no local Postgres. It never touches SATURN or a live database. MySQL/MongoDB snippets stay *illustrative*.
- TypeScript in 08's integrated implementation: `tsc --noEmit` in a scratchpad project with the real packages installed.
- Everything else is illustrative unless stated otherwise.
