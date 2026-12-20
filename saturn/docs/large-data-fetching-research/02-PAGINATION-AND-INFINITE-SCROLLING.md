# 02 — Pagination and Infinite Scrolling

**Scope.** This document covers every way to move through a large, ordered result set one slice at a time: offset, page-based, keyset (seek), cursor, Relay-style connections, infinite scrolling, Load More, virtual pagination and hybrids. For each it gives the SQL (PostgreSQL first, with MySQL notes), the REST and GraphQL API shape, the MongoDB form, and the client side (TanStack Query v5 `useInfiniteQuery` with an `IntersectionObserver` sentinel). It also covers stable ordering, the composite indexes keyset needs, opaque cursors, backward paging, behaviour under concurrent inserts and deletes, and how to show totals. General indexing and `EXPLAIN` belong to [05](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md). This document covers only the indexing that pagination needs. Rendering long lists belongs to [04](./04-FRONTEND-RENDERING-OPTIMIZATION.md).

**Last verified:** 2026-12-12

**Versions covered**

| Component | Version used here |
|---|---|
| PostgreSQL docs | "current" = PostgreSQL 19 docs (the pages fetched show "PostgreSQL 19.0 Documentation") |
| SQL test engine | PGlite 0.6.3, which reports `PostgreSQL 19.0 (PGlite 0.6.3) on wasm32-unknown-emscripten` |
| MySQL docs | Reference Manual 8.4 |
| MongoDB docs | MongoDB Manual "current" (`cursor.skip()`, `cursor.sort()`) |
| GraphQL | GraphQL Cursor Connections Specification (relay.dev) |
| TanStack Query | v5. The example code was type-checked against `@tanstack/react-query` 5.107.1 with `@types/react` 18.3.31 |
| Node.js | 24.19.0 (used to run the TypeScript tests with built-in type stripping) |
| `pg` types | `@types/pg` 8.23.1 (used for type-checking only) |

> **How to read the "Tested" labels.** Every PostgreSQL block marked `-- Tested:` was executed on PGlite (real PostgreSQL compiled to WebAssembly, single process, in memory) seeded with synthetic data. No real or live database was touched. PGlite runs in one WASM process with a small buffer pool, so its **absolute timings mean little**. Only the **plan shapes, row counts and buffer counts** are meaningful, and only relative to each other. All timings are quoted as *observed in this one PGlite run, not a benchmark*. MySQL and MongoDB code is `// Illustrative` (not run). The test files are listed in [Appendix A](#appendix-a-test-files-and-what-they-showed).

---

## Table of contents

1. [Vocabulary: cursor vs keyset vs seek](#1-vocabulary-cursor-vs-keyset-vs-seek)
2. [The test data set](#2-the-test-data-set)
3. [Offset pagination](#3-offset-pagination)
4. [Page-based pagination](#4-page-based-pagination)
5. [Why deep OFFSET is O(offset): the evidence](#5-why-deep-offset-is-ooffset-the-evidence)
6. [Stable sort order and the unique tie-breaker](#6-stable-sort-order-and-the-unique-tie-breaker)
7. [Keyset (seek) pagination](#7-keyset-seek-pagination)
8. [Cursor pagination: the API contract](#8-cursor-pagination-the-api-contract)
9. [Relay-style cursor connections (GraphQL)](#9-relay-style-cursor-connections-graphql)
10. [MongoDB: range-based pagination vs `skip()`](#10-mongodb-range-based-pagination-vs-skip)
11. [Consistency under concurrent inserts, deletes and updates](#11-consistency-under-concurrent-inserts-deletes-and-updates)
12. [Total counts: exact, estimated, capped, or "has more"](#12-total-counts-exact-estimated-capped-or-has-more)
13. [Infinite scrolling](#13-infinite-scrolling)
14. [Load More](#14-load-more)
15. [Virtual pagination](#15-virtual-pagination)
16. [Hybrid pagination](#16-hybrid-pagination)
17. [Comparison table](#17-comparison-table)
18. [Choosing a strategy](#18-choosing-a-strategy)
19. [Pagination-specific indexing checklist](#19-pagination-specific-indexing-checklist)
20. [Related documents](#related-documents)
21. [Sources](#sources)
22. [Open questions / unverified](#open-questions--unverified)
23. [Appendix A: test files and what they showed](#appendix-a-test-files-and-what-they-showed)

---

## 1. Vocabulary: cursor vs keyset vs seek

These terms are often mixed up. This library uses them as defined in [RESEARCH_PLAN §4](./RESEARCH_PLAN.md):

| Term | Level | Meaning |
|---|---|---|
| **Offset pagination** | Query | `LIMIT n OFFSET k`. The database produces the first `k + n` rows in order and throws the first `k` away. |
| **Page-based pagination** | UI / API | The client asks for "page 7 of size 50". Underneath it is usually offset (`k = (page − 1) × size`). |
| **Keyset pagination** | Query (SQL technique) | `WHERE (sort_col, id) < (:last_sort, :last_id) ORDER BY sort_col DESC, id DESC LIMIT n`. It continues from the last row seen instead of counting rows. |
| **Seek method** | Query | **The same technique as keyset pagination, under another name.** Markus Winand: "This approach—called *seek method* or *keyset pagination*—solves the problem of drifting results" ([use-the-index-luke.com/no-offset](https://use-the-index-luke.com/no-offset)). |
| **Cursor pagination** | API contract | The server gives the client an **opaque token** meaning "continue from here", and the client sends it back. The token usually encodes keyset values, but the client never looks inside. *Cursor = API level, keyset = query level.* |
| **Relay connection** | GraphQL contract | A standard shape for cursor pagination in GraphQL: `edges { cursor node }`, `pageInfo`, and the arguments `first/after/last/before`. |
| **SQL cursor** (`DECLARE … CURSOR`) | Database session | **Not the same thing.** It is a server-side, stateful cursor inside a transaction (see [§11.4](#114-when-you-need-a-true-snapshot)). |

Infinite scrolling, Load More and virtual pagination are **UI patterns**. Each one needs one of the query techniques above underneath it.

---

## 2. The test data set

All PostgreSQL experiments use this seed: 1,000,000 synthetic orders, three tenants, five common statuses plus one rare status (`refunded`, 0.1 %), and `created_at` values that **repeat about four times** (one timestamp per four rows), so the sort column has ties on purpose. (One exception: `01-offset-vs-keyset.sql` uses the same seed without the `refunded` case and with only the `(created_at, id)` index; [Appendix A](#appendix-a-test-files-and-what-they-showed) lists each file.)

```sql
-- Tested: PGlite 0.6.3 (PostgreSQL 19.0), 1,000,000 rows
create table orders (
  id           bigint primary key,
  org_id       int not null,
  status       text not null,
  created_at   timestamptz not null,
  total_cents  int not null,
  note         text
);
insert into orders
select g,
       1 + (g % 3),
       case when g % 1000 = 0 then 'refunded'
            else (array['pending','paid','shipped','delivered','cancelled'])[1 + (g % 5)] end,
       timestamptz '2026-01-01' + ((g / 4) * interval '1 second'),
       ((g::bigint * 7919) % 500000)::int,
       repeat('x', 60)
from generate_series(1, 1000000) g;
create index orders_created_id_idx on orders (created_at desc, id desc);
vacuum analyze orders;
-- check: 1,000,000 rows, 250,001 distinct created_at values
```

---

## 3. Offset pagination

### What

The client sends `offset` and `limit`, or a page number that the server turns into an offset. The query is `ORDER BY … LIMIT n OFFSET k`.

### How it works

PostgreSQL's documentation on `LIMIT` and `OFFSET` is explicit: *"The rows skipped by an `OFFSET` clause still have to be computed inside the server; therefore a large `OFFSET` might be inefficient."* ([queries-limit](https://www.postgresql.org/docs/current/queries-limit.html)). With an index that matches the `ORDER BY`, the executor walks `k + n` index entries and discards the first `k`. Without such an index, it reads every qualifying row and sorts them before it can return anything.

The same page warns that `LIMIT` without a unique order returns *"an unpredictable subset of the query's rows"*, and that different `LIMIT`/`OFFSET` values *"will give inconsistent results"* unless `ORDER BY` fixes the order ([queries-limit](https://www.postgresql.org/docs/current/queries-limit.html)). Offset therefore needs a unique tie-breaker as much as keyset does ([§6](#6-stable-sort-order-and-the-unique-tie-breaker)).

### When to use

- Small or bounded result sets (a few thousand rows, or a filter that is always narrow).
- Admin tables where users really need "jump to page 37" and the table is not huge.
- Any sort order, including sorts that have no supporting index, as long as the set is small.

### When not to

- Large tables where users (or crawlers, exports, sync jobs) go deep. The cost grows with the offset ([§5](#5-why-deep-offset-is-ooffset-the-evidence)).
- Feeds and lists that change while people page through them. Rows get duplicated or skipped ([§11](#11-consistency-under-concurrent-inserts-deletes-and-updates)).
- Batch jobs that walk a whole table. Use keyset instead.

### Trade-offs and limitations

| + | − |
|---|---|
| Random access to any page | Cost is O(offset + limit) rows read |
| Trivial to implement, every ORM supports it | Results drift under concurrent writes |
| Pairs naturally with "page X of Y" | "of Y" needs a `COUNT(*)`, which is O(matching rows) ([§12](#12-total-counts-exact-estimated-capped-or-has-more)) |

### Example: PostgreSQL

```sql
-- Tested shape: PGlite 0.6.3 (PostgreSQL 19.0), 1,000,000 rows, run at offsets 0 / 10,000 / 900,000 (§5)
-- page 3 of size 20  ->  offset = (3 - 1) * 20 = 40
select id, created_at, total_cents
from orders
order by created_at desc, id desc   -- unique order: created_at has ties, id breaks them
limit 20 offset 40;
```

**Mitigations if you must keep offset**

1. **Cap the depth**, for example reject `offset > 10_000` and ask the user to filter or sort instead. This is a recommendation, not a database feature.
2. **Deferred join**: run the deep `OFFSET` over a narrow index only, then fetch the full rows for just the `n` ids. This is tested in [§5.3](#53-deferred-join-cheaper-but-still-ooffset). It reduces the pages touched, but it is still O(offset).
3. **Turn it into a hybrid**: offset for the first few pages, keyset after that ([§16](#16-hybrid-pagination)).

### Example: MySQL (illustrative)

```sql
-- Illustrative (MySQL 8.4). Same rule: ORDER BY must end in a unique column.
SELECT id, created_at, total_cents
FROM orders
ORDER BY created_at DESC, id DESC
LIMIT 20 OFFSET 40;
```

MySQL documents the tie problem directly: *"If multiple rows have identical values in the `ORDER BY` columns, the server is free to return those rows in any order, and may do so differently depending on the overall execution plan."* It adds that *"an `ORDER BY` query with and without `LIMIT` may return rows in different orders"*, and recommends adding columns to make the order deterministic ([MySQL LIMIT optimization](https://dev.mysql.com/doc/refman/8.4/en/limit-optimization.html)). The `LIMIT 40, 20` (offset, count) spelling also exists in MySQL **(unverified in this pass; the fetched page does not discuss OFFSET)**.

### Example: REST shape for offset

```http
GET /v1/orders?limit=20&offset=40&sort=-created_at
```

```json
{
  "data": [ { "id": "999960", "created_at": "2026-01-03T21:26:30Z", "total_cents": 12345 } ],
  "pagination": { "limit": 20, "offset": 40, "total": 1000000 }
}
```

`total` is optional and expensive ([§12](#12-total-counts-exact-estimated-capped-or-has-more)). Navigation links can also go in an RFC 8288 `Link` header ([§8.5](#85-rest-shape-query-parameters-envelope-and-the-link-header)).

---

## 4. Page-based pagination

### What

A UI and API convention: `?page=7&per_page=50`, with page numbers and often "page 7 of 312". It is a **presentation of offset**, not a different query technique: `offset = (page − 1) × per_page`.

### How it works

The API maps the page number to an offset and usually runs a second query for the total so that it can show the last page. GitHub's REST API is a well-known example. Its paginated responses carry a `link` header with `rel="next"`, `rel="prev"`, `rel="first"` and `rel="last"`, and its docs warn that *"the link to the last page won't be included if it can't be calculated"*. Each paginated endpoint *"will use the `page`, `before`/`after`, or `since` query parameters"*, which means GitHub mixes page-based and cursor-style endpoints ([GitHub REST pagination](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api)).

### When to use / when not to

The same as offset, plus:

- Use it when the page number has meaning to users (printed reports, "go to page", SEO-indexable category pages with a bounded size).
- Avoid it when the total is expensive and nobody needs it. A "Next" button without "of 312" removes the `COUNT(*)`.

### Trade-offs

Page numbers are **not stable identifiers** for content. Page 7 today and page 7 after 50 inserts show different rows. Bookmarked or shared page URLs drift. Keyset-based URLs (`?after=<cursor>`) do not drift, but they cannot be typed in by hand.

### Example: Postgres plus a total in two statements

```sql
-- Illustrative: parameterized form of queries tested with literal values in 01/04-*.sql
-- 1) the page
select id, created_at from orders where org_id = $1
order by created_at desc, id desc limit $2 offset ($3 - 1) * $2;
-- 2) the total (O(matching rows); see §12 for cheaper options)
select count(*) from orders where org_id = $1;
```

Do **not** fold the total into the page query with `count(*) over ()`. The window aggregate has to see every row before `LIMIT` can stop. Tested on 1,000,000 rows:

```text
-- Tested: PGlite 0.6.3, 1,000,000 rows (05-window-count.sql)
-- W1: select id, created_at, count(*) over () ... order by created_at desc, id desc limit 20
Limit (actual ... rows=20.00)
  ->  WindowAgg (actual ... rows=20.00)
        Storage: Disk  Maximum Storage: 25391kB
        ->  Index Only Scan using orders_created_id_idx on orders (actual ... rows=1000000.00)
Execution Time: 315.579 ms        <- observed in this one PGlite run, not a benchmark
-- W2: the same page without the window count
Limit (actual ... rows=20.00)
  ->  Index Only Scan using orders_created_id_idx on orders (actual ... rows=20.00)
        Buffers: shared hit=4
Execution Time: 0.026 ms          <- observed in this one PGlite run, not a benchmark
```

The window version read **1,000,000** index entries and spilled about 25 MB to disk to return 20 rows. The plain version read **20** entries from 4 buffers.

---

## 5. Why deep OFFSET is O(offset): the evidence

### 5.1 Offset vs keyset on the same page

The query asks for "rows 900,001–900,020 in `created_at DESC, id DESC` order" both ways. The keyset cursor is the last row of the previous page (`id = 100001`, `created_at = 2026-01-01 06:56:40`).

```sql
-- Tested: PGlite 0.6.3 (PostgreSQL 19.0), 1,000,000 rows (01-offset-vs-keyset.sql)
explain (analyze, buffers, costs off)
select id, created_at, total_cents from orders
order by created_at desc, id desc limit 20 offset 900000;

explain (analyze, buffers, costs off)
select id, created_at, total_cents from orders
where (created_at, id) < (timestamptz '2026-01-01 00:00:00+00' + interval '25000 seconds', 100001)   -- = 06:56:40
order by created_at desc, id desc limit 20;
```

Plan excerpts:

```text
-- OFFSET 900000
Limit (actual time=213.445..213.452 rows=20.00 loops=1)
  Buffers: shared hit=13257 read=4949 written=4099
  ->  Index Scan using orders_created_id_idx on orders (actual time=0.005..156.412 rows=900020.00 loops=1)

-- KEYSET, same 20 rows
Limit (actual time=0.020..0.026 rows=20.00 loops=1)
  Buffers: shared hit=3 read=1 written=1
  ->  Index Scan using orders_created_id_idx on orders (actual time=0.019..0.023 rows=20.00 loops=1)
        Index Cond: (ROW(created_at, id) < ROW(... '06:56:40'::interval), 100001))
```

| Query | Index entries walked (`rows` on the scan) | Buffers touched | Time (observed in this one PGlite run, not a benchmark) |
|---|---:|---:|---:|
| `OFFSET 0` | 20 | 4 | 0.125 ms |
| `OFFSET 10000` | 10,020 | 206 | 3.3 ms |
| `OFFSET 900000` | **900,020** | **18,206** | 213 ms |
| Keyset at the same position as `OFFSET 900000` | **20** | **4** | 0.056 ms |

A set-difference check confirmed that the two queries return **the same 20 rows** (`differences = 0`).

**What this shows:** offset cost grows linearly with the offset (20 → 10,020 → 900,020 entries). The keyset query does one B-tree descent to the cursor position and then reads exactly `n` entries, wherever it starts. This matches the PostgreSQL docs: with an index matching `ORDER BY … LIMIT n`, *"the first n rows can be retrieved directly, without scanning the remainder at all"* ([indexes-ordering](https://www.postgresql.org/docs/current/indexes-ordering.html)). The keyset `WHERE` makes "the first n rows" start at the cursor.

### 5.2 Keyset without a matching index is not magic

The same keyset query was run after dropping `orders_created_id_idx`:

```text
-- Tested: PGlite 0.6.3, 1,000,000 rows
Limit (actual time=84.636..84.642 rows=20.00 loops=1)
  ->  Sort (actual ... rows=20.00)
        Sort Key: created_at DESC, id DESC
        Sort Method: top-N heapsort  Memory: 27kB
        ->  Seq Scan on orders (actual ... rows=100000.00)
              Filter: (ROW(created_at, id) < ROW(...))
              Rows Removed by Filter: 900000
```

Without the composite index, keyset becomes a full scan plus a top-N sort. **Keyset pagination is only as good as the index behind it.**

### 5.3 Deferred join: cheaper, but still O(offset)

```sql
-- Tested: PGlite 0.6.3 (PostgreSQL 19.0), 1,000,000 rows (04-counts-deferred-hybrid.sql)
select o.id, o.created_at, o.total_cents, o.note
from (select id from orders order by created_at desc, id desc limit 20 offset 900000) page
join orders o using (id)
order by o.created_at desc, o.id desc;
```

```text
Sort (actual ... rows=20.00)
  Buffers: shared hit=60 read=3453
  ->  Nested Loop (actual ... rows=20.00)
        ->  Limit (actual ... rows=20.00)
              ->  Index Only Scan using orders_created_id_idx on orders (actual ... rows=900020.00)
                    Heap Fetches: 0
        ->  Index Scan using orders_pkey on orders o (actual ... rows=1.00 loops=20)
```

| Variant | Index entries walked | Buffers | Time (observed in this one PGlite run, not a benchmark) |
|---|---:|---:|---:|
| Plain `OFFSET 900000`, full rows | 900,020 | 18,206 | 208 ms |
| Deferred join | 900,020 | 3,513 | 170 ms |
| Keyset | 20 | 4 | < 0.1 ms |

The inner query can be an *index-only* scan, so it does not visit the table for each skipped row. That is why it touched about 5× fewer buffers here. It still walks all 900,020 entries. `Heap Fetches: 0` is the best case, because the table had just been vacuumed. PostgreSQL checks the visibility map, and *"if it's not set, the heap entry must be visited … so no performance advantage is gained over a standard index scan"* ([index-only scans](https://www.postgresql.org/docs/current/indexes-index-only-scans.html)). On a table with heavy recent writes the saving shrinks.

---

## 6. Stable sort order and the unique tie-breaker

**Rule:** the `ORDER BY` of any paginated query must be a **total order**. Its last column(s) must be unique, usually the primary key.

- PostgreSQL: *"When using `LIMIT`, it is important to use an `ORDER BY` clause that constrains the result rows into a unique order"* ([queries-limit](https://www.postgresql.org/docs/current/queries-limit.html)). Without `ORDER BY`, *"the rows will be returned in an unspecified order … it must not be relied on"* ([queries-order](https://www.postgresql.org/docs/current/queries-order.html)).
- MySQL: rows with equal sort keys may come back *"in any order"*, and that order can differ with and without `LIMIT` ([MySQL LIMIT optimization](https://dev.mysql.com/doc/refman/8.4/en/limit-optimization.html)).
- MongoDB: *"`$sort` … is not a 'stable sort'"*, and you should *"include at least one field in your sort that contains unique values. The easiest way … is to include the `_id` field"* ([cursor.sort](https://www.mongodb.com/docs/manual/reference/method/cursor.sort/)).
- Use The Index, Luke: *"Paging requires a deterministic sort order"* ([fetch-next-page](https://use-the-index-luke.com/sql/partial-results/fetch-next-page)).

### What goes wrong without it (tested)

Ten orders where ids 3, 4 and 5 share `created_at = 10:00`, page size 6, newest first, with keyset on `created_at` **alone**:

```sql
-- Tested: PGlite 0.6.3 (PostgreSQL 19.0), 10 rows (02-ties-nulls-consistency.sql)
-- Excerpt from 02-ties-nulls-consistency.sql. The table used in §6 and §7.4:
create table o (id int primary key, created_at timestamptz not null, shipped_at timestamptz);
insert into o values
 (1,'2026-01-01 09:00',null),(2,'2026-01-01 09:30','2026-01-02'),(3,'2026-01-01 10:00','2026-01-03'),
 (4,'2026-01-01 10:00','2026-01-03'),(5,'2026-01-01 10:00',null),(6,'2026-01-01 11:00','2026-01-04'),
 (7,'2026-01-01 12:00','2026-01-05'),(8,'2026-01-01 12:30','2026-01-05'),(9,'2026-01-01 13:00','2026-01-06'),
 (10,'2026-01-01 14:00','2026-01-07');
-- page 1 (order by created_at desc limit 6) returned ids: 10, 9, 8, 7, 6, 5   <- 5 is one of the three 10:00 rows
select id from o where created_at <  '2026-01-01 10:00' order by created_at desc limit 6;
--   -> 2, 1            ids 4 and 3 are SKIPPED forever
select id from o where created_at <= '2026-01-01 10:00' order by created_at desc limit 6;
--   -> 3, 4, 5, 2, 1   id 5 is DUPLICATED
```

With the tie-breaker:

```sql
-- Tested: PGlite 0.6.3 (PostgreSQL 19.0), 10 rows (table o, defined above)
-- page 1 (order by created_at desc, id desc limit 6): 10, 9, 8, 7, 6, 5 ; cursor = (10:00, 5)
select id, created_at from o
where (created_at, id) < ('2026-01-01 10:00', 5)
order by created_at desc, id desc limit 6;
--   -> 4, 3, 2, 1      nothing skipped, nothing repeated
```

Which of the three tied rows landed on page 1 was the engine's free choice (here it picked 5). With a non-unique sort, page boundaries depend on the plan. **The tie-breaker also matters for offset pagination**: if the plan changes between two page requests (new statistics, a new index), tied rows can move across a page boundary.

---

## 7. Keyset (seek) pagination

### What

Remember the sort-key values of the last row returned. The next page is "rows that sort strictly after that row", read straight from an index in sort order. *Keyset* and *seek method* name the same technique ([use-the-index-luke.com/no-offset](https://use-the-index-luke.com/no-offset)).

### How it works

```mermaid
flowchart TB
    subgraph OFF["OFFSET 900000 LIMIT 20"]
        direction LR
        A1["B-tree descent to the start of the index"] --> A2["walk 900,000 entries and discard them"] --> A3["return the next 20"]
    end
    subgraph KEY["WHERE (created_at, id) less than cursor, LIMIT 20"]
        direction LR
        B1["B-tree descent straight to the cursor key"] --> B2["return the next 20 entries"] --> B3["stop: the Limit node asks for no more"]
    end
```

The B-tree index on `(created_at DESC, id DESC)` stores entries in exactly the page order. A comparison on the full key `(created_at, id)` becomes an **index condition** (`Index Cond:` in the plan). PostgreSQL can therefore start the scan at the cursor and stop after `n` rows. The `EXPLAIN` docs describe the stop: *"the Limit node stopped requesting rows after it got two, so the actual row count is only 2"* ([using-explain](https://www.postgresql.org/docs/current/using-explain.html)).

**Complexity:** O(log N) for the descent plus O(n) for the page, independent of depth. With a selective filter that is *not* in the index, add the rows skipped by the filter ([§7.5](#75-filters-combined-with-keyset)).

### When to use

- Large tables, feeds, infinite scroll, Load More, sync and export jobs, API list endpoints.
- Data that changes while people page through it.

### When not to

- When users need random access to arbitrary page numbers (use offset on small sets, or a hybrid, [§16](#16-hybrid-pagination)).
- When the user can sort by many columns and you cannot afford an index for each sort. Keyset without an index degrades to a scan plus sort ([§5.2](#52-keyset-without-a-matching-index-is-not-magic)).

### 7.1 The row-value comparison

```sql
WHERE (created_at, id) < ($1, $2)
```

PostgreSQL semantics, from [functions-comparisons §9.26.5](https://www.postgresql.org/docs/current/functions-comparisons.html): *"For the `<`, `<=`, `>` and `>=` cases, the row elements are compared left-to-right, stopping as soon as an unequal or null pair of elements is found. If either of this pair of elements is null, the result of the row comparison is unknown (null)."* So `(a, b) < (x, y)` means `a < x OR (a = x AND b < y)`, which is exactly "after the cursor" in a `DESC, DESC` order.

Use The Index, Luke notes that PostgreSQL *"supports row values since 8.4 and uses them for index access"* ([fetch-next-page](https://use-the-index-luke.com/sql/partial-results/fetch-next-page)). The plans above confirm this on PostgreSQL 19: `Index Cond: (ROW(created_at, id) < ROW(...))`.

**Direction cheat-sheet (all sort columns in the same direction):**

| Display order | Next page | Previous page (then reverse the rows) |
|---|---|---|
| `ORDER BY a DESC, id DESC` | `(a, id) < (:a, :id)` `ORDER BY a DESC, id DESC` | `(a, id) > (:a, :id)` `ORDER BY a ASC, id ASC` |
| `ORDER BY a ASC, id ASC` | `(a, id) > (:a, :id)` `ORDER BY a ASC, id ASC` | `(a, id) < (:a, :id)` `ORDER BY a DESC, id DESC` |

### 7.2 The composite index it needs

The index must contain **the equality-filter columns first, then the sort columns in sort order, then the tie-breaker**:

```sql
-- next/prev over all orders
create index orders_created_id_idx      on orders (created_at desc, id desc);
-- the common multi-tenant shape: tenant first
create index orders_org_created_id_idx  on orders (org_id, created_at desc, id desc);
```

Direction rules from [indexes-ordering](https://www.postgresql.org/docs/current/indexes-ordering.html):

- A B-tree can be scanned in either direction. An index on `(x, y)` *"can satisfy `ORDER BY x, y` if we scan forward, or `ORDER BY x DESC, y DESC` if we scan backward."* So `(created_at desc, id desc)` and `(created_at, id)` both serve the same keyset query. The `DESC` spelling only documents intent and affects where NULLs sit.
- **Mixed directions need a matching index**: *"There is no way to get that ordering from a plain index, but it is possible if the index is defined as `(x ASC, y DESC)` or `(x DESC, y ASC)`."*
- The backward page uses the same index scanned backward. This was tested in [§7.6](#76-backward-pagination-previous-page).

### 7.3 Mixed sort directions

`ORDER BY total_cents ASC, id DESC` cannot be written as one row comparison, because a row comparison applies the same operator to every element. There are three options, all tested on 1,000,000 rows (03-filters-backward-mixed.sql) with `create index … (total_cents asc, id desc)`.

**(a) Plain OR expansion: correct, but the index cannot seek.**

```sql
-- Tested: PGlite 0.6.3 (PostgreSQL 19.0), 1,000,000 rows
where total_cents > 250000 or (total_cents = 250000 and id < 600000)
order by total_cents asc, id desc limit 20;
```

```text
Index Only Scan using orders_total_asc_id_desc_idx on orders (actual ... rows=20.00)
  Filter: ((total_cents > 250000) OR ((total_cents = 250000) AND (id < 600000)))
  Rows Removed by Filter: 500001
  Buffers: shared hit=1 read=1918 written=1918
```

There is no `Index Cond`, so the scan started at the beginning of the index and filtered 500,001 rows.

**(b) Add a redundant range predicate on the leading column: seeks.**

```sql
-- Tested: PGlite 0.6.3 (PostgreSQL 19.0), 1,000,000 rows
where total_cents >= 250000
  and (total_cents > 250000 or (total_cents = 250000 and id < 600000))
order by total_cents asc, id desc limit 20;
```

```text
Index Only Scan using orders_total_asc_id_desc_idx on orders (actual ... rows=20.00)
  Index Cond: (total_cents >= 250000)
  Filter: ((total_cents > 250000) OR ((total_cents = 250000) AND (id < 600000)))
  Rows Removed by Filter: 1
  Buffers: shared hit=3 read=1 written=1
```

This is the same trick Use The Index, Luke recommends for databases without good row-value support: add `sale_date <= ?` *"so the database can use it for index access"* ([fetch-next-page](https://use-the-index-luke.com/sql/partial-results/fetch-next-page)). The filter only removes the tied rows at the boundary.

**(c) Negate a numeric key in an expression index so that all keys go the same way.**

```sql
-- Tested: PGlite 0.6.3 (PostgreSQL 19.0), 1,000,000 rows
create index orders_total_negid_idx on orders (total_cents, (-id));
select id, total_cents from orders
where (total_cents, -id) > (250000, -600000)
order by total_cents, -id limit 20;
```

```text
Index Scan using orders_total_negid_idx on orders (actual ... rows=20.00)
  Index Cond: (ROW(total_cents, (- id)) > ROW(250000, '-600000'::integer))
```

Forms (b) and (c) returned **identical** rows (`differences = 0`). Note: while the `(total_cents asc, id desc)` index also existed, the planner preferred it for query (c), adding an `Incremental Sort` with `Presorted Key: total_cents` and an inferred `Index Cond: (total_cents >= 250000)`. Planners make their own choices, so always check the plan. Option (c) only works for numeric (negatable) keys. For text keys use (b), or a `DESC` column in the index plus form (b).

### 7.4 NULLs in sort keys

A row comparison returns NULL as soon as the deciding pair contains a NULL ([functions-comparisons](https://www.postgresql.org/docs/current/functions-comparisons.html)). In a `WHERE`, NULL means the row is **silently dropped**:

```sql
-- Tested: PGlite 0.6.3 (PostgreSQL 19.0), 10 rows (table o from §6; excerpt from 02-ties-nulls-consistency.sql)
select id, shipped_at, (shipped_at, id) < ('2026-01-08', 100) as cmp from o order by id;
-- id 1: shipped_at null -> cmp null      (never returned by a keyset page)
-- id 2: 2026-01-02      -> cmp true
-- id 5: shipped_at null -> cmp null
```

Options, from simplest to most flexible:

1. Make sort columns `NOT NULL`. This is the best option when you can.
2. Sort by a non-null expression and index that expression. Tested:
   ```sql
   -- Tested: PGlite 0.6.3 (PostgreSQL 19.0), 10 rows (table o from §6)
   -- NULL shipped_at sorts last in DESC order
   where (coalesce(shipped_at, '-infinity'), id) < ('2026-01-03', 4)
   order by coalesce(shipped_at, '-infinity') desc, id desc;
   -- -> 3, 2, 5, 1   (the two NULL rows come last instead of disappearing)
   -- index: create index on o ((coalesce(shipped_at, '-infinity')) desc, id desc);
   ```
3. Page through the NULL group separately (`WHERE shipped_at IS NULL AND id < :id`) once the non-null group is exhausted, and keep a flag in the cursor.

Defaults to keep in mind: *"null values sort as if larger than any non-null value; that is, `NULLS FIRST` is the default for `DESC` order, and `NULLS LAST` otherwise"* ([queries-order](https://www.postgresql.org/docs/current/queries-order.html)).

### 7.5 Filters combined with keyset

Keyset composes with equality filters, but the index must lead with them. Tested with the rare status `refunded` (1,000 of 1,000,000 rows):

```sql
-- Tested: PGlite 0.6.3 (PostgreSQL 19.0), 1,000,000 rows
select id, created_at from orders
where status = 'refunded' and (created_at, id) < ('2026-01-08', 1e15::bigint)
order by created_at desc, id desc limit 20;
```

| Index available | Plan | Rows discarded | Buffers |
|---|---|---:|---:|
| `(created_at desc, id desc)` only | `Index Scan`, `Filter: (status = 'refunded')` | **18,981** | 388 |
| `(status, created_at desc, id desc)` | `Index Only Scan`, `Index Cond: ((status = 'refunded') AND (ROW(created_at, id) < ROW(...)))` | 0 | 4 |

The general rule: **(equality filters…, sort keys…, tie-breaker)**. A filter missing from the index is applied row by row while walking the sort index. This is cheap when the filter matches most rows and terrible when it matches few: on average about 1/selectivity rows are read per row returned. Range filters (`total > 100`) generally cannot come before the sort keys without breaking the index order. Put them after, or accept the filtering cost. The multi-tenant shape `(org_id, created_at desc, id desc)` gave `Index Cond: ((org_id = 2) AND (ROW(created_at, id) < ROW(...)))` with 4 buffers. When row-level security adds a tenant predicate, the same index serves it. How SATURN's RLS interacts with this is covered in [08](./08-PRODUCTION-ARCHITECTURE.md).

Supporting every combination of user-chosen filters and sorts with keyset is a general indexing problem (multiple composite indexes, partial indexes, or a search engine). It belongs to [05](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md).

### 7.6 Backward pagination (previous page)

Flip the comparison and the sort direction, take `n`, then restore display order:

```sql
-- Tested: PGlite 0.6.3 (PostgreSQL 19.0), 1,000,000 rows (run with literal cursor values)
select * from (
  select id, created_at from orders
  where (created_at, id) > ($1, $2)          -- $1,$2 = FIRST row of the current page
  order by created_at asc, id asc limit 20
) prev
order by created_at desc, id desc;
```

```text
Sort (actual ... rows=20.00)
  Sort Key: orders.created_at DESC, orders.id DESC
  Sort Method: quicksort  Memory: 25kB
  ->  Limit (actual ... rows=20.00)
        ->  Index Only Scan Backward using orders_created_id_idx on orders (actual ... rows=20.00)
              Index Cond: (ROW(created_at, id) > ROW(...))
```

The same `DESC` index is scanned backward, and the outer sort touches only 20 rows. A test of the full handler confirmed that going three pages forward and then two pages back returns exactly pages 2 and 1 ([§8.6](#86-tested-nodejs-handler-with-pg)).

### 7.7 Jumping

Keyset cannot jump to "page 37": *"you cannot directly navigate to arbitrary pages"* ([use-the-index-luke.com/no-offset](https://use-the-index-luke.com/no-offset)). It **can** jump to a *value* (a date, a name prefix, an id) in O(log N), because any value is a valid seek position. See [§16](#16-hybrid-pagination).

### 7.8 MySQL notes (illustrative)

```sql
-- Illustrative (MySQL 8.4, InnoDB).
CREATE INDEX orders_created_id_idx ON orders (created_at DESC, id DESC);

-- Row-constructor form (correct semantics):
SELECT id, created_at FROM orders
WHERE (created_at, id) < (?, ?)
ORDER BY created_at DESC, id DESC
LIMIT 20;

-- Expanded form, with the redundant leading-column bound, which MySQL's docs
-- suggest may give "more complete index use":
SELECT id, created_at FROM orders
WHERE created_at <= ?
  AND (created_at < ? OR (created_at = ? AND id < ?))
ORDER BY created_at DESC, id DESC
LIMIT 20;
```

What the sources say. The MySQL pages were fetched, and re-fetched on 2026-12-12 during the review fix, and the quotes below were checked word for word against them. The reviewer's own fetch of dev.mysql.com got HTTP 403, so the reviewer could not confirm them independently:

- The MySQL manual says that *"The optimizer is less likely to use available indexes if the row constructor columns do not cover the prefix of an index."* Its example `c1=1 AND (c2,c3) > (1,1)` used only `c1` (`key_len=4`). The rewritten form `c1 = 1 AND (c2 > 1 OR ((c2 = 1) AND (c3 > 1)))` got `type: range, key_len: 12`. The manual's advice: *"avoid mixing row constructors with `AND`/`OR` expressions. Use one or the other"* ([row-constructor-optimization](https://dev.mysql.com/doc/refman/8.4/en/row-constructor-optimization.html)).
- The documented *range* optimization for row constructors covers `(col_1, col_2) IN ((…),(…))` only ([range-optimization](https://dev.mysql.com/doc/refman/8.4/en/range-optimization.html)). The fetched page does not say whether `(a, b) < (?, ?)` alone gets range access.
- Use The Index, Luke states that MySQL *"evaluates row value expressions correctly but cannot use them as access predicate during an index access"* ([fetch-next-page](https://use-the-index-luke.com/sql/partial-results/fetch-next-page)). That page does not date the claim against MySQL 8.4. **(Unverified for 8.4: check with `EXPLAIN` on your version.)**
- MySQL honours `DESC` in index definitions (InnoDB, B-tree), and an index `(c1 ASC, c2 DESC)` serves `ORDER BY c1 ASC, c2 DESC` with a forward scan and no filesort ([descending-indexes](https://dev.mysql.com/doc/refman/8.4/en/descending-indexes.html)). That is the MySQL answer to mixed directions.
- `ORDER BY … LIMIT` stops early when the order comes from an index: *"If ordering is done by using an index, this is very fast. If a filesort must be done, all rows that match the query without the `LIMIT` clause are selected"* ([limit-optimization](https://dev.mysql.com/doc/refman/8.4/en/limit-optimization.html)).

**Recommendation for MySQL:** use the expanded form with the redundant leading bound, and confirm `type: range` and the expected `key_len` in `EXPLAIN`.

---

## 8. Cursor pagination: the API contract

### What

The server returns an opaque string, and the client passes it back to get the next (or previous) page. Clients must not parse it. The Relay spec says the cursor is *"opaque"* to the client ([GraphQL Cursor Connections](https://relay.dev/graphql/connections.htm)). Stripe's list API is a REST example: `starting_after` / `ending_before` take an object id, and the response carries `has_more` ([Stripe pagination](https://docs.stripe.com/api/pagination)).

### How it works

```mermaid
sequenceDiagram
    participant C as Client
    participant A as API
    participant D as PostgreSQL
    C->>A: GET /v1/orders?limit=20
    A->>D: keyset query, LIMIT 21
    D-->>A: 21 rows
    A->>A: keep 20, has_more = true, encode last row keys and sort and filter hash, sign
    A-->>C: data, next_cursor, Link rel=next
    C->>A: GET /v1/orders?limit=20&cursor=TOKEN
    A->>A: verify signature, check version, sort and filter hash, parse keys
    alt invalid or stale cursor
        A-->>C: 400 invalid_cursor, restart from page 1
    else valid
        A->>D: WHERE (created_at, id) < (k1, k2) LIMIT 21
        D-->>A: rows
        A-->>C: next page
    end
```

### 8.1 What goes in a cursor

| Field | Why |
|---|---|
| **All sort-key values of the boundary row**, including the tie-breaker | Without them the server cannot seek. A cursor that holds only the `id` forces an extra lookup (`SELECT created_at FROM orders WHERE id = $1`), which also breaks if that row was deleted. |
| **The sort it was made for** | A `created_at` cursor makes no sense under `ORDER BY total`. |
| **A hash of the filters** | A cursor from `status=paid` applied to `status=any` returns a confusing slice. |
| **Direction** (`next` / `prev`), or use separate `after` / `before` parameters | Determines `<` vs `>` and the scan direction. |
| **A format version** | Lets you change the format later and reject old tokens cleanly. |
| *(Optional)* issued-at time | Lets you expire cursors, for example after a schema change. |

**Changing the sort or any filter invalidates the cursor.** The server should reject it with a clear error (for example `400 invalid_cursor`), and the client should restart from page 1. The client-side equivalent is putting filters and sort in the query key, so that a change creates a new list ([§13](#13-infinite-scrolling)).

### 8.2 Encoding: base64url JSON, optionally signed

- **base64url** (RFC 4648 §5) replaces `+` and `/` with `-` and `_`, so the token is URL-safe. Padding may be skipped *"if the data length is known implicitly"* ([RFC 4648](https://www.rfc-editor.org/rfc/rfc4648.html)).
- **Opaque is not secret.** base64 is an encoding, not encryption. Anyone can decode the token and read `created_at` and `id`. If the keys are sensitive, encrypt the token (for example AES-GCM) rather than only signing it. That is a recommendation, not something tested here.
- **Signing (HMAC)** stops clients from forging or editing cursors and from depending on the internal format. It is **not** the security boundary. Tenant scoping must still come from the session (`WHERE org_id = $session_org`), never from the cursor. All cursor values must still be bound as parameters, never concatenated into SQL.
- **Precision:** encode sort keys **exactly as the database stores them**. See [§8.4](#84-a-tested-pitfall-timestamp-precision).

### 8.3 Tested cursor module

```ts
// Tested: Node 24.19.0 (type stripping) + tsc 5.9.3 --strict; exercised by the PGlite test in §8.6
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/** What a cursor remembers. Short keys keep the token small. */
export interface CursorPayload {
  v: 1;                       // format version, so the format can change later
  s: string;                  // sort the cursor was made for, e.g. "created_at:desc"
  f: string;                  // hash of the filters the cursor was made for
  d: 'next' | 'prev';         // direction to continue in
  k: [string, string];        // keyset values: [created_at as exact ISO text, id as text]
}

export class InvalidCursorError extends Error {}

const b64url = (buf: Buffer) => buf.toString('base64url');

/** Stable hash of the filters: same filters -> same hash, key order ignored. */
export function filterHash(filters: Record<string, unknown>): string {
  const canonical = JSON.stringify(Object.keys(filters).sort().map((k) => [k, filters[k]]));
  return createHash('sha256').update(canonical).digest('base64url').slice(0, 16);
}

export function encodeCursor(p: CursorPayload, secret: string): string {
  const body = b64url(Buffer.from(JSON.stringify(p)));
  const sig = b64url(createHmac('sha256', secret).update(body).digest());
  return `${body}.${sig}`;
}

const TOKEN_RE = /^[A-Za-z0-9_-]{1,1024}\.[A-Za-z0-9_-]{43}$/; // body.sig, exactly 2 parts, base64url only

export function decodeCursor(
  token: unknown,                       // unknown: a query string can also yield an array
  secret: string,
  expect: { s: string; f: string },
): CursorPayload {
  // Node's base64url decoder is lenient (it ignores stray characters), so check the shape first.
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw new InvalidCursorError('malformed cursor');
  const [body, sig] = token.split('.') as [string, string];
  const want = createHmac('sha256', secret).update(body).digest();   // 32 bytes = 43 base64url chars
  const got = Buffer.from(sig, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) {
    throw new InvalidCursorError('cursor signature mismatch');
  }
  let p: CursorPayload;
  try {
    p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw new InvalidCursorError('cursor is not JSON');
  }
  if (p === null || typeof p !== 'object' || p.v !== 1 || (p.d !== 'next' && p.d !== 'prev')
      || !Array.isArray(p.k) || p.k.length !== 2 || typeof p.k[0] !== 'string' || typeof p.k[1] !== 'string') {
    throw new InvalidCursorError('unsupported cursor');
  }
  // A cursor is only valid for the sort and filters it was made with.
  if (p.s !== expect.s) throw new InvalidCursorError('sort changed; restart from page 1');
  if (p.f !== expect.f) throw new InvalidCursorError('filters changed; restart from page 1');
  if (!/^\d{1,19}$/.test(p.k[1])) throw new InvalidCursorError('bad id in cursor');
  if (Number.isNaN(Date.parse(p.k[0]))) throw new InvalidCursorError('bad timestamp in cursor');
  return p;
}
```

Notes: `timingSafeEqual` throws when the buffer lengths differ, hence the length check first. Rotating the HMAC secret invalidates all outstanding cursors. If you rotate, accept the old key for a grace period.

### 8.4 A tested pitfall: timestamp precision

PostgreSQL `timestamptz` stores microseconds. A JavaScript `Date` holds milliseconds. A cursor built from a `Date` (the default `pg` parsing of `timestamptz`) is **slightly earlier** than the real value. Under `DESC` order, `(created_at, id) < (truncated, id)` then excludes the remaining rows that share the true timestamp.

The test seeded 5,000 rows with microsecond timestamps and three-way ties, then walked tenant 1 (2,500 rows) in pages of 37:

```text
-- Tested: Node 24.19.0 + PGlite 0.6.3 (ts/test.ts)
naive Date-based cursor: 2467 rows returned of 2500; missing=33, duplicates=0
forward walk status=any: 2500 rows in 68 pages, no gaps/dupes: OK      <- handler using to_json(created_at) #>> '{}'
```

The fix used in the handler below: select the key as text with `to_json(created_at) #>> '{}'`. JSON output of a timestamp is ISO 8601 with full precision, for example `2026-03-01T00:00:01.000001+00:00`. Pass it back as `$1::timestamptz`. Alternatives are to configure the driver to return `timestamptz` as a string, or to use an integer key (`bigint` epoch microseconds, or an identity column).

### 8.5 REST shape: query parameters, envelope and the `Link` header

**Request parameters**

| Parameter | Notes |
|---|---|
| `limit` | Clamp it on the server (e.g. 1–100). Stripe documents `limit` *"ranging between 1 and 100"*, default 10 ([Stripe](https://docs.stripe.com/api/pagination)). |
| `cursor` (or `after` / `before`) | Opaque. Stripe uses `starting_after` and `ending_before` and makes them *"mutually exclusive"* ([Stripe](https://docs.stripe.com/api/pagination)). |
| filters, `sort` | Part of the cursor's validity ([§8.1](#81-what-goes-in-a-cursor)). |

**Response envelope** (the shape the tested handler returns; the row is from the test seed, the cursors are shortened):

```json
{
  "data": [ { "id": "1500", "created_at": "2026-03-01T00:08:20.0005+00:00", "status": "paid", "total_cents": 5500 } ],
  "page_info": {
    "has_next_page": true,
    "has_previous_page": true,
    "next_cursor": "eyJ2IjoxLCJzIjoiY3JlYXRlZF9hdDpkZXNjIi…<sig>",
    "prev_cursor": "eyJ2IjoxLCJzIjoiY3JlYXRlZF9hdDpkZXNjIi…<sig>"
  }
}
```

Stripe's v1 shape for comparison: `{ "object": "list", "url": "/v1/customers", "has_more": false, "data": [ … ] }` ([Stripe](https://docs.stripe.com/api/pagination)).

**`Link` header (RFC 8288).** The grammar is `Link = #link-value` and `link-value = "<" URI-Reference ">" *( OWS ";" OWS link-param )`, with several links comma-separated in one field ([RFC 8288 §3](https://www.rfc-editor.org/rfc/rfc8288.html)). Relation types come from the IANA "Link Relations" registry, which lists `next` and `prev` (both referencing the HTML spec), `first` and `last` (reference RFC 8288), and `previous` as a *"Synonym for 'prev'"* ([IANA link relations](https://www.iana.org/assignments/link-relations/link-relations.xhtml)).

```http
HTTP/1.1 200 OK
Content-Type: application/json
Link: <https://api.example.test/v1/orders?limit=20&cursor=eyJ2Ijox…>; rel="next", <https://api.example.test/v1/orders?limit=20&cursor=eyJ2Ijox…>; rel="prev"
```

With cursor pagination, `first` is simply the URL without a cursor. `last` is usually omitted, the same as GitHub when it *"can't be calculated"* ([GitHub](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api)). Put the cursor URLs in **both** the body and the header: browsers' `fetch` exposes cross-origin response headers only if CORS allows them, while the body always works (recommendation).

### 8.6 Tested Node.js handler with `pg`

The handler takes any object with `query(text, values)`. That interface is satisfied by `pg.Pool` and `pg.PoolClient` (checked with `tsc` against `@types/pg` 8.23.1) and by PGlite (used to run the test).

```ts
// Tested: Node 24.19.0 + PGlite 0.6.3 (ts/test.ts); tsc 5.9.3 --strict incl. pg.Pool assignability
import { decodeCursor, encodeCursor, filterHash, type CursorPayload } from './cursor.ts';

/** The one method we need; satisfied by pg.Pool, pg.PoolClient and PGlite. */
export interface Queryable {
  query<R>(text: string, values?: unknown[]): Promise<{ rows: R[] }>;
}

export interface ListParams {
  orgId: number;
  status?: string;
  limit?: number;     // anything that is not an integer falls back to the default
  cursor?: unknown;   // raw query value: string, array or undefined; decodeCursor validates it
}

interface Row { id: string; created_at: string; status: string; total_cents: number }

const SORT = 'created_at:desc';
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;

export async function listOrders(db: Queryable, p: ListParams, secret: string, baseUrl: string) {
  // NaN, 2.5 or undefined would reach SQL as an invalid bigint: accept integers only, then clamp.
  const limit = Number.isInteger(p.limit) ? Math.min(Math.max(p.limit!, 1), MAX_LIMIT) : DEFAULT_LIMIT;
  const filters = { orgId: p.orgId, status: p.status ?? null };
  const f = filterHash(filters);
  const cur: CursorPayload | null = p.cursor !== undefined && p.cursor !== '' ? decodeCursor(p.cursor, secret, { s: SORT, f }) : null;
  const backward = cur?.d === 'prev';

  const values: unknown[] = [p.orgId];
  let where = 'org_id = $1';
  if (p.status) { values.push(p.status); where += ` and status = $${values.length}`; }
  if (cur) {
    values.push(cur.k[0], cur.k[1]);
    const a = values.length - 1, b = values.length;
    // next: rows "after" the cursor in DESC order are smaller; prev: larger.
    where += ` and (created_at, id) ${backward ? '>' : '<'} ($${a}::timestamptz, $${b}::bigint)`;
  }
  values.push(limit + 1); // one extra row tells us whether another page exists
  const dir = backward ? 'asc' : 'desc';
  const sql = `
    -- to_json gives ISO 8601 with full microseconds, independent of the session's DateStyle;
    -- the same exact text is used for output and for the cursor
    select id::text as id, to_json(created_at) #>> '{}' as created_at, status, total_cents
    from orders
    where ${where}
    order by created_at ${dir}, id ${dir}
    limit $${values.length}`;
  const { rows } = await db.query<Row>(sql, values);

  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  if (backward) page.reverse(); // always return rows in the display order (DESC)

  // Relay-like semantics: one side is known from the extra row; the other from having a cursor.
  const hasNext = backward ? true : more;
  const hasPrev = backward ? more : cur !== null;
  const first = page[0], last = page[page.length - 1];
  const mk = (r: Row, d: 'next' | 'prev') =>
    encodeCursor({ v: 1, s: SORT, f, d, k: [r.created_at, r.id] }, secret);
  const nextCursor = hasNext && last ? mk(last, 'next') : null;
  const prevCursor = hasPrev && first ? mk(first, 'prev') : null;

  // RFC 8288 Link header with IANA-registered relation types.
  const link = (c: string, rel: string) => {
    const u = new URL(baseUrl);
    u.searchParams.set('limit', String(limit));
    if (p.status) u.searchParams.set('status', p.status);
    u.searchParams.set('cursor', c);
    return `<${u.toString()}>; rel="${rel}"`;
  };
  const linkHeader = [nextCursor && link(nextCursor, 'next'), prevCursor && link(prevCursor, 'prev')]
    .filter(Boolean).join(', ');

  return {
    body: {
      data: page,
      page_info: { has_next_page: hasNext, has_previous_page: hasPrev, next_cursor: nextCursor, prev_cursor: prevCursor },
    },
    linkHeader,
  };
}
```

What the test asserted (all passed):

```text
-- Tested: Node 24.19.0 + PGlite 0.6.3, 5,000 rows with microsecond timestamps and ties (ts/test.ts)
forward walk status=any: 2500 rows in 68 pages, no gaps/dupes: OK      (equals one big ORDER BY)
forward walk status=paid: 833 rows in 23 pages, no gaps/dupes: OK
backward pages equal forward pages; first page has_previous_page=false: OK
tampered cursor, changed status, changed org: all rejected: OK
limit NaN/2.5 -> default 20; junk suffix, 3-part token, array, number, garbage cursors rejected; ISO output: OK
```

Wiring it into a framework is ordinary code. This part is illustrative:

```ts
// Illustrative (Fastify). The org comes from the authenticated session, never from the cursor.
app.get('/v1/orders', async (req, reply) => {
  // Query values are strings, arrays (?cursor=a&cursor=b) or missing. Prefer a route schema; at minimum
  // let the handler validate: a non-integer limit falls back to 20, a non-string cursor is a 400.
  const q = req.query as { limit?: string; cursor?: unknown; status?: string };
  try {
    const { body, linkHeader } = await listOrders(pool, {
      orgId: req.user.orgId, status: q.status, limit: q.limit === undefined ? undefined : Number(q.limit), cursor: q.cursor,
    }, process.env.CURSOR_SECRET!, `${req.protocol}://${req.hostname}/v1/orders`);
    if (linkHeader) reply.header('Link', linkHeader);
    return body;
  } catch (e) {
    if (e instanceof InvalidCursorError) return reply.code(400).send({ error: 'invalid_cursor', message: e.message });
    throw e;
  }
});
```

**Design notes**

- `has_previous_page` on a forward page is "we came from somewhere" (`cur !== null`), not a database check. That is cheap and nearly always right. A row inserted before the first page can still exist, and the client gets it by refreshing from the top. The Relay spec explicitly allows this kind of shortcut ([§9](#9-relay-style-cursor-connections-graphql)).
- **Validate before SQL.** `Number("abc")` is `NaN` and `Number("2.5")` is `2.5`. Both survive `Math.min/Math.max` and reach PostgreSQL as an invalid `bigint` (a 500). The handler accepts integers only. `decodeCursor` takes `unknown` and checks the token shape with a regex before decoding, because Node's base64url decoder is lenient: in the reviewer's test a signature with `!!` appended was accepted before this check was added. It also rejects tokens that do not have exactly two parts, and array or number values.
- **Output and cursor use the same exact text.** `to_json(created_at) #>> '{}'` is ISO 8601 with microseconds whatever the session's `DateStyle`/`TimeZone`, unlike `created_at::text`. It is used both for the `created_at` field and for the cursor.
- `LIMIT n+1` costs one extra index entry and replaces a `COUNT(*)` ([§12](#12-total-counts-exact-estimated-capped-or-has-more)).
- An alternative to a direction inside the cursor is **position-only cursors** plus `?after=` / `?before=` (Stripe-style, and the Relay arguments). Both are fine. Pick one per API.

---

## 9. Relay-style cursor connections (GraphQL)

### What

The **GraphQL Cursor Connections Specification** ([relay.dev/graphql/connections.htm](https://relay.dev/graphql/connections.htm)) standardizes cursor pagination in GraphQL. Relay, Apollo Client and many server libraries understand it, and so does Shopify's Admin API ([Shopify GraphQL pagination](https://shopify.dev/docs/api/usage/pagination-graphql)).

### The contract (from the spec)

- A type whose name ends in `Connection` *"must have fields named `edges` and `pageInfo`"*. `pageInfo` is a non-null `PageInfo`.
- An **edge** has `node` (which *"cannot return a list"*) and `cursor`, a value that serializes as a String and is opaque to the client.
- **Arguments:** forward with `first` (non-negative integer) and `after`, backward with `last` and `before`. A connection must support at least one pair. Edge order *"should be the same when using `first`/`after` as when using `last`/`before`"*.
- **Algorithm:** `ApplyCursorsToEdges(allEdges, before, after)` removes edges up to and including `after` and from `before` onward. `EdgesToReturn` then keeps the first `first` and/or the last `last`. Using `first` and `last` together is discouraged.
- **`PageInfo`:** `hasNextPage` and `hasPreviousPage` (non-null Boolean), and `startCursor` and `endCursor` (nullable; null when there are no results). When paginating forward with `first`/`after`, the server must report whether more edges follow. Whether earlier edges exist only has to be reported *if it can do so efficiently*; otherwise `hasPreviousPage` may be `false`. The mirror rule applies to `last`/`before`.

### Schema

```graphql
# Illustrative
type Query {
  # Filters (e.g. status) are omitted here; if you add one, bind it into the cursor as in §8.
  orders(first: Int, after: String, last: Int, before: String): OrderConnection!
}
type OrderConnection {
  edges: [OrderEdge!]!
  pageInfo: PageInfo!
  totalCount: Int        # optional extra field, the spec allows them; expensive, see §12
}
type OrderEdge {
  cursor: String!
  node: Order!
}
type PageInfo {
  hasNextPage: Boolean!
  hasPreviousPage: Boolean!
  startCursor: String
  endCursor: String
}
```

Shopify's forward-pagination example, copied from its docs (pages hold at most 250 nodes, and Shopify limits *"pagination of arrays of objects to 25,000 objects"*). Shopify says *"In almost all cases, querying `nodes` and `pageInfo` is preferred to querying `edges`"*. The same page also shows an `edges { cursor node { title } }` variant ([Shopify](https://shopify.dev/docs/api/usage/pagination-graphql)):

```graphql
query ($numProducts: Int!, $cursor: String){
  products(first: $numProducts, after: $cursor) {
    nodes {
      title
    }
    pageInfo {
      hasNextPage
      endCursor
    }
  }
}
```

`nodes` is a common shortcut alongside `edges`. It is not part of the connections spec, which requires only `edges` and `pageInfo`.

### Resolver: Relay arguments mapped to keyset

In Relay every edge has its own cursor, and direction comes from the argument (`after` vs `before`). So the cursor only needs the position. The query is the same keyset query as in §8.6. The spec says to throw an error when `first` or `last` is negative. It discourages `first` together with `last`. This resolver supports only the two common pairs, `first`/`after` and `last`/`before`, and rejects other combinations. Rejecting them is a design choice: the spec algorithm defines `first` + `before`, but few clients use it. The test walked all 2,500 rows forward (`first: 41`) and backward (`last: 41`), and both matched one big `ORDER BY`. It also checked that `first: -1`, `first: 2.5`, `first`+`last` and `first`+`before` are rejected.

```ts
// Tested: Node 24.19.0 + PGlite 0.6.3 (ts/test.ts, section 6); tsc 5.9.3 --strict
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Queryable } from './list-orders.ts';

/** Relay cursors encode the position only; direction comes from after/before. */
type Pos = { k: [string, string] };
const SECRET = process.env.CURSOR_SECRET;
if (!SECRET) throw new Error('CURSOR_SECRET is not set'); // never fall back to a known secret
const RE = /^[A-Za-z0-9_-]{1,512}\.[A-Za-z0-9_-]{43}$/;
const encodePos = (r: { created_at: string; id: string }) => {
  const body = Buffer.from(JSON.stringify({ k: [r.created_at, r.id] })).toString('base64url');
  return `${body}.${createHmac('sha256', SECRET).update(body).digest('base64url')}`;
};
function decodePos(c: unknown): Pos {
  if (typeof c !== 'string' || !RE.test(c)) throw new Error('invalid cursor');
  const [body, sig] = c.split('.') as [string, string];
  const want = createHmac('sha256', SECRET).update(body).digest();
  if (!timingSafeEqual(Buffer.from(sig, 'base64url'), want)) throw new Error('invalid cursor');
  const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Pos;
  if (!Array.isArray(p.k) || typeof p.k[0] !== 'string' || !/^\d{1,19}$/.test(String(p.k[1]))) throw new Error('invalid cursor');
  return p;
}

export interface ConnArgs { first?: number | null; after?: string | null; last?: number | null; before?: string | null }

export async function ordersConnection(db: Queryable, orgId: number, args: ConnArgs) {
  const { first, after, last, before } = args;
  // Spec: "If first is less than 0: Throw an error." (the same for last)
  for (const [name, v] of [['first', first], ['last', last]] as const) {
    if (v != null && (!Number.isInteger(v) || v < 0)) throw new Error(`${name} must be a non-negative integer`);
  }
  // This resolver supports the two common forms only: first/after (forward) and last/before (backward).
  if (first != null && last != null) throw new Error('use either first or last');
  if ((first != null && before != null) || (last != null && after != null)) {
    throw new Error('use first with after, or last with before');
  }
  const backward = last != null || before != null;
  const n = Math.min((backward ? last : first) ?? 20, 100);
  const pos = backward ? (before != null ? decodePos(before) : null) : (after != null ? decodePos(after) : null);

  const values: unknown[] = [orgId];
  let where = 'org_id = $1';
  if (pos) {
    values.push(pos.k[0], pos.k[1]);
    where += ` and (created_at, id) ${backward ? '>' : '<'} ($2::timestamptz, $3::bigint)`;
  }
  values.push(n + 1);
  const dir = backward ? 'asc' : 'desc';
  const { rows } = await db.query<{ id: string; created_at: string }>(
    `select id::text as id, to_json(created_at) #>> '{}' as created_at from orders
     where ${where} order by created_at ${dir}, id ${dir} limit $${values.length}`, values);
  const more = rows.length > n;
  const page = rows.slice(0, n);
  if (backward) page.reverse();

  const edges = page.map((node) => ({ cursor: encodePos(node), node }));
  return {
    edges,
    pageInfo: {
      // The side we page towards is exact (n+1 rows); the other side uses the spec's "may return false" allowance.
      hasNextPage: backward ? before != null : more,
      hasPreviousPage: backward ? more : after != null,
      startCursor: edges[0]?.cursor ?? null,
      endCursor: edges.at(-1)?.cursor ?? null,
    },
  };
}
```

On the client, Apollo Client ships a `relayStylePagination` field policy (`import { relayStylePagination } from "@apollo/client/utilities"`). Apollo's docs note that cursors based on element ids are *"more resilient to list mutations than the `offset`-based strategy"* ([Apollo cursor-based pagination](https://www.apollographql.com/docs/react/pagination/cursor-based)). How client caches merge pages is covered in [03](./03-CACHING-AND-STATE-MANAGEMENT.md).

**N+1 inside edges** (resolving `node.customer` for 50 edges) is a GraphQL execution problem. DataLoader is covered in [05](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md).

---

## 10. MongoDB: range-based pagination vs `skip()`

MongoDB's manual states the cost directly: *"The `skip()` method requires the server to scan from the beginning of the input results set before beginning to return results. As the offset increases, `skip()` will become slower."* It recommends range queries instead: they *"can use indexes to avoid scanning unwanted documents, typically yielding better performance as the offset grows"* ([cursor.skip](https://www.mongodb.com/docs/manual/reference/method/cursor.skip/)).

```js
// Illustrative — offset style (cost grows with the page number). Shape from the MongoDB manual.
db.orders.find({ orgId: 2 })
  .sort({ _id: -1 })
  .skip((pageNumber - 1) * nPerPage)
  .limit(nPerPage);

// Illustrative — range style on a unique, monotonic field (_id), newest first. Shape from the MongoDB manual.
db.orders.find({ orgId: 2, _id: { $lt: lastSeenId } })
  .sort({ _id: -1 })
  .limit(nPerPage);
```

**Range pagination on a non-unique field plus a tie-breaker.** MongoDB has no row-value comparison, so write the expansion, with the redundant bound on the leading field. Back it with a compound index in the same order:

```js
// Illustrative
db.orders.createIndex({ orgId: 1, createdAt: -1, _id: -1 });

db.orders.find({
  orgId: 2,
  createdAt: { $lte: last.createdAt },              // redundant bound: lets the index seek
  $or: [
    { createdAt: { $lt: last.createdAt } },
    { createdAt: last.createdAt, _id: { $lt: last._id } },
  ],
}).sort({ createdAt: -1, _id: -1 }).limit(21);       // n + 1 for "has more"
```

Why the `_id` tie-breaker: `$sort` *"is not a 'stable sort'"*, and including `_id` guarantees *"the returned sort order will always be the same across multiple executions"*. Why the index: *"If MongoDB cannot use an index or indexes to obtain the sort order, MongoDB must perform an in-memory sort"*. A top-k sort beyond 100 MB writes temporary files unless `allowDiskUse(false)` is set, in which case the query fails ([cursor.sort](https://www.mongodb.com/docs/manual/reference/method/cursor.sort/)). Check `explain()` for a `SORT` stage. Whether the planner turns the `$or` above into tight index bounds depends on the version. Verify with `explain()` **(unverified)**.

---

## 11. Consistency under concurrent inserts, deletes and updates

### 11.1 Offset drifts, keyset does not (tested)

A feed with ids 1–9 is read newest first in pages of 3. Between page reads, a row is inserted and then another is deleted:

```sql
-- Tested: PGlite 0.6.3 (PostgreSQL 19.0) (excerpt from 02-ties-nulls-consistency.sql; results shown as comments)
create table feed (id int primary key);
insert into feed select generate_series(1, 9);
-- page 1 (both methods):                                      9,8,7
insert into feed values (10);                -- a new row arrives at the top
-- OFFSET page 2 (offset 3):                                   7,6,5   <- 7 DUPLICATED
-- KEYSET page 2 (id < 7):                                     6,5,4
delete from feed where id = 9;               -- a row already read is deleted
-- OFFSET page 3 (offset 6, rows now 10,8,7,6,5,4,3,2,1):      3,2,1   <- 4 SKIPPED (never shown)
-- KEYSET page 3 (id < 4):                                     3,2,1
```

| Reader | Rows seen across 3 pages | Duplicates | Missed |
|---|---|---|---|
| Offset | 9,8,7, **7**,6,5, 3,2,1 | 7 | **4** |
| Keyset | 9,8,7, 6,5,4, 3,2,1 | none | none (of the rows that existed when reading started) |

**Why:** an offset is a *position*, and positions shift when rows are inserted or deleted *before* it. A keyset cursor is a *value*, and inserts or deletes elsewhere do not move it. Use The Index, Luke makes the same point: with offset *"you'll get duplicates in case there were new rows inserted between fetching two pages"* ([no-offset](https://use-the-index-luke.com/no-offset)).

### 11.2 What keyset does *not* give you

- **New rows before the cursor are not shown.** Row 10 above is never reached by paging forward. The client sees it by refreshing from the top (pull-to-refresh, a "3 new orders" banner, or a refetch). Real-time push is covered in [06](./06-REALTIME-AND-STREAMING-DATA.md).
- **Rows whose sort key changes can move across the cursor.** If you sort by `updated_at` and a row is updated while someone is paging, it jumps to the top. It is then either never seen (it was ahead of the cursor) or seen twice (it moved from behind the cursor to ahead of it and is shown again on refresh). Prefer immutable sort keys (`created_at`, `id`) for feeds. Use `updated_at` cursors for **sync** jobs, which *want* to see changed rows again, and make the consumer idempotent.
- **Deleted cursor rows are fine.** The cursor holds values, not a row reference, so the seek still works. Cursors that hold only an id and look up the rest are the exception ([§8.1](#81-what-goes-in-a-cursor)).

### 11.3 Client-side refetch interacts with this

TanStack Query refetches an infinite query sequentially from the first page: *"When an infinite query becomes `stale` and needs to be refetched, each group is fetched `sequentially`, starting from the first one. This ensures that even if the underlying data is mutated, we're not using stale cursors and potentially getting duplicates or skipping records."* With `maxPages: 3`, *"If a refetch is needed, only 3 pages will be refetched sequentially."* ([TanStack infinite queries](https://tanstack.com/query/latest/docs/framework/react/guides/infinite-queries)). After a background refetch, page 2 is re-requested with the **new** page 1's cursor, so the list converges to the current data. Caching and refetch policy are covered in [03](./03-CACHING-AND-STATE-MANAGEMENT.md).

### 11.4 When you need a true snapshot

For exports or reconciliations that must see one consistent state:

- **Bound the walk.** At the start, record `max_id` or the current time and add `AND id <= :max_id` (append-only tables) to every page. New rows are then ignored deterministically.
- **SQL cursor in a transaction**: `DECLARE … CURSOR` lets you *"retrieve a small number of rows at a time out of a larger query"*, but without `WITH HOLD` it *"can only be used within the current transaction"*. `WITH HOLD` rows *"are copied into a temporary file or memory area"* ([DECLARE](https://www.postgresql.org/docs/current/sql-declare.html)). This suits a single long-running worker. It does not suit stateless HTTP pagination, because it pins a connection (or materializes the whole result) per client. Streaming exports are covered in [06](./06-REALTIME-AND-STREAMING-DATA.md).

---

## 12. Total counts: exact, estimated, capped, or "has more"

### 12.1 Exact `COUNT(*)` is O(matching rows)

The PostgreSQL wiki: counting *"can be rather slow because PostgreSQL has to check visibility for all rows, due to the MVCC model"* ([Count estimate](https://wiki.postgresql.org/wiki/Count_estimate)). Tested:

```text
-- Tested: PGlite 0.6.3 (PostgreSQL 19.0), 1,000,000 rows (04-counts-deferred-hybrid.sql)
-- select count(*) from orders;
Aggregate (actual ... rows=1.00)
  ->  Index Only Scan using orders_pkey on orders (actual ... rows=1000000.00)
        Heap Fetches: 0
Execution Time: 198.914 ms     <- observed in this one PGlite run, not a benchmark
-- select count(*) from orders where org_id = 2;
  ->  Index Only Scan using orders_org_created_id_idx on orders (actual ... rows=333334.00)
        Index Cond: (org_id = 2)
Execution Time: 66.464 ms      <- observed in this one PGlite run, not a benchmark
```

Even the best plan (index-only, all pages visible) reads every matching index entry. Compared with a 20-row keyset page (4 buffers), the count is the most expensive part of a "page X of Y" UI.

### 12.2 The options

| Approach | Cost | Accuracy | Tested result | Use when |
|---|---|---|---|---|
| **`LIMIT n+1` → `has_more`** | n+1 entries | Exact for "is there more" | `LIMIT 21`: 21 rows, 4 buffers | Default for cursor/keyset APIs, infinite scroll, Load More |
| **Capped count** `count(*) from (… limit 1001)` | ≤ cap entries | Exact up to the cap, then "1,000+" | 1,001 rows, 8 buffers, 0.35 ms (observed in this one PGlite run, not a benchmark) | Filter UIs that want "about how many" |
| **Catalog estimate** `pg_class.reltuples` | O(1) | Whole table only, as fresh as the last `VACUUM`/`ANALYZE` | `1000000` | "~1M orders" dashboards with no filter |
| **Planner estimate** from `EXPLAIN (FORMAT JSON)` | One plan, no execution | Depends on statistics | estimate **~66–67k** (67,363 in this run; varies per `ANALYZE` sample) vs exact **66,667** for `org_id = 2 AND status = 'paid'` | Filtered "~67k results" labels |
| **Exact `COUNT(*)`** | O(matching rows) | Exact at that instant | 1,000,000 entries read for the whole table | Small sets, or when legally/financially required |
| **Maintained counter** (trigger or summary table) | O(1) to read, cost moved to writes | Exact if maintained transactionally | not tested | Hot, fixed counts (per-tenant totals). See [05](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md) |
| `count(*) over ()` in the page query | O(all matching rows), may spill | Exact | 1,000,000 entries, 25 MB on disk ([§4](#4-page-based-pagination)) | **Avoid** on large sets |

**Catalog estimate.** PostgreSQL reads `relpages` and `reltuples` from `pg_class`. *"These numbers are current as of the last `VACUUM` or `ANALYZE` on the table"*, and the planner scales `reltuples` when the current page count differs ([row-estimation-examples](https://www.postgresql.org/docs/current/row-estimation-examples.html)).

```sql
-- Tested: PGlite 0.6.3 (PostgreSQL 19.0), 1,000,000 rows
select reltuples::bigint as estimate from pg_class where oid = 'public.orders'::regclass;   -- 1000000
```

**Planner estimate for a filtered query** (adapted from the PostgreSQL wiki):

```sql
-- Tested: PGlite 0.6.3 (PostgreSQL 19.0), 1,000,000 rows
create function count_estimate(query text) returns bigint language plpgsql as $$
declare plan jsonb;
begin
  execute format('EXPLAIN (FORMAT JSON) %s', query) into plan;
  return (plan->0->'Plan'->>'Plan Rows')::bigint;
end $$;

select count_estimate('select 1 from orders where org_id = 2 and status = ''paid''') as estimated,  -- 67363 in this run (66,1xx in a reviewer re-run: ANALYZE samples)
       (select count(*) from orders where org_id = 2 and status = 'paid')            as exact;      -- 66667
```

The wiki warns: *"Do not pass an unsanitized `query` to this function, as it is subject to SQL injection"*. Estimates are also off when statistics are stale ([Count estimate](https://wiki.postgresql.org/wiki/Count_estimate)). Build the query text on the server from whitelisted filters, never from user input. The gap of about 1 % here (the estimate changes with each `ANALYZE` sample) comes from uniform synthetic data, where the planner's independence assumption happens to hold. Correlated real-world filters can be off by much more **(general planner behaviour; not measured here)**.

**UI recommendation:** show "1,000+" or "about 67,000" rather than paying for an exact count on every page view. Offer an exact count on demand, for example a "count exactly" action or an export summary.

---

## 13. Infinite scrolling

### What

New pages load automatically when the user nears the end of the list. MDN lists *"Implementing 'infinite scrolling' websites, where more and more content is loaded and rendered as you scroll"* as a primary use of the Intersection Observer API ([MDN Intersection Observer API](https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API)).

### How it works

1. **Data:** a cursor/keyset API ([§8](#8-cursor-pagination-the-api-contract)). Offset gives duplicates and gaps under writes ([§11](#11-consistency-under-concurrent-inserts-deletes-and-updates)) and gets slower the further the user scrolls.
2. **Trigger:** an empty **sentinel** element after the last row, watched by an `IntersectionObserver`. This is better than `scroll` listeners, which run on every scroll event on the main thread. The observer callback *"is executed on the main thread"*, so keep it short ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API)).
   - `rootMargin` *"grow[s] or shrink[s] each side of the root element's bounding box before computing intersections"*. A positive bottom margin (e.g. `"0px 0px 600px 0px"`) starts loading before the sentinel is visible.
   - `threshold` defaults to `0`: the callback runs *"as soon as the target element intersects or touches the boundary of the root"*.
   - The callback *"will always fire the first render cycle after `observe()` is called"*, reporting the current state ([MDN observe()](https://developer.mozilla.org/en-US/docs/Web/API/IntersectionObserver/observe)). In the spec, a registration starts with `previousThresholdIndex = -1`, so the first update always queues an entry ([W3C Intersection Observer, WD 2023-10-18](https://www.w3.org/TR/intersection-observer/)). This matters: if a short page leaves the sentinel on screen, re-observing after each fetch triggers the next load. No scroll is needed.
3. **State:** TanStack Query v5 `useInfiniteQuery`, which stores `data.pages` and `data.pageParams` and works out `hasNextPage` from `getNextPageParam` ([TanStack infinite queries](https://tanstack.com/query/latest/docs/framework/react/guides/infinite-queries)).
4. **Rendering:** past a few hundred rows, virtualize. See [04](./04-FRONTEND-RENDERING-OPTIMIZATION.md).

```mermaid
sequenceDiagram
    participant U as User
    participant L as List and sentinel
    participant IO as IntersectionObserver
    participant Q as useInfiniteQuery
    participant API as API keyset
    U->>L: scrolls down
    L->>IO: sentinel enters root plus rootMargin
    IO->>Q: callback isIntersecting true
    alt hasNextPage and not isFetching
        Q->>API: queryFn with pageParam = next_cursor
        API-->>Q: page with data and next_cursor
        Q->>Q: append to data.pages, getNextPageParam gives the new cursor
        Q-->>L: re-render with new rows
        Note over L,IO: effect re-observes, first callback reports the current state
    else no next page or already fetching
        IO-->>Q: ignored
    end
    opt maxPages reached
        Q->>Q: drop the page at the other end, hasPreviousPage becomes true
    end
```

### TanStack Query v5 API (the parts pagination needs)

From the guide and the reference ([guide](https://tanstack.com/query/latest/docs/framework/react/guides/infinite-queries), [reference](https://tanstack.com/query/latest/docs/framework/react/reference/functions/useInfiniteQuery)). Quotes about `hasNextPage`, `cancelRefetch` and refetching are from the guide:

| Option / field | Meaning (v5) |
|---|---|
| `initialPageParam` | **Required.** *"The page param to start from when an infinite query has no pages yet."* Use `null` for "no cursor". |
| `getNextPageParam(lastPage, allPages, lastPageParam, allPageParams)` | **Required.** Returns the next param, or `null`/`undefined` for no more. Guide: *"A `hasNextPage` boolean is now available and is `true` if `getNextPageParam` returns a value other than `null` or `undefined`"*. |
| `getPreviousPageParam(firstPage, …)` | Optional. Enables `fetchPreviousPage` and `hasPreviousPage`. |
| `maxPages` | *"Maximum number of pages to store in the data of an infinite query."* The guide pairs it with **both** `getNextPageParam` and `getPreviousPageParam` *"to allow fetching pages when needed in both directions"*. Refetch only refetches the stored pages. |
| `fetchNextPage({ cancelRefetch })` | Only one fetch runs per infinite query. Calling it during a fetch *"runs the risk of overwriting data refreshes"*. Guide: *"you can utilize the `{ cancelRefetch: false }` option (default: true) within `fetchNextPage`."* Check `isFetching` first, especially for automatic triggers such as scroll. |
| `isFetchingNextPage` / `isFetchingPreviousPage` | Tell "loading more" apart from a background refresh. |
| `isFetchNextPageError` | Reference: *"Will be `true` if the query failed while fetching the next page."* In the v5.107.1 type definitions this state is `InfiniteQueryObserverRefetchErrorResult`: `status` is `'error'` **and `data` still holds the loaded pages**. So do not replace the whole list on `status === 'error'`. |
| Refetch | Pages are refetched sequentially from the first one ([§11.3](#113-client-side-refetch-interacts-with-this)). |

The guide also shows APIs without a cursor: derive the next param from `lastPageParam` (e.g. `lastPageParam + 1`, or `undefined` when the last page is empty) ([guide](https://tanstack.com/query/latest/docs/framework/react/guides/infinite-queries)). That turns infinite scroll into offset paging, with all of offset's drift.

### Example: React + TanStack Query v5 + sentinel

```tsx
// Tested: tsc 5.9.3 --strict against @tanstack/react-query 5.107.1 and @types/react 18.3.31 (type-check only; not rendered)
import { useInfiniteQuery, type QueryFunctionContext } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

export interface Order { id: string; created_at: string; status: string; total_cents: number }
export interface OrdersPage {
  data: Order[];
  page_info: { has_next_page: boolean; has_previous_page: boolean; next_cursor: string | null; prev_cursor: string | null };
}
type OrdersKey = readonly ['orders', 'infinite', { status?: string }];

async function fetchOrdersPage({ queryKey, pageParam, signal }: QueryFunctionContext<OrdersKey, string | null>): Promise<OrdersPage> {
  const [, , filters] = queryKey;
  const url = new URL('/v1/orders', window.location.origin);
  url.searchParams.set('limit', '50');
  if (filters.status) url.searchParams.set('status', filters.status);
  if (pageParam) url.searchParams.set('cursor', pageParam);
  const res = await fetch(url, { signal }); // signal: TanStack Query aborts when the query is cancelled
  if (!res.ok) throw new Error(`GET /v1/orders failed: ${res.status}`);
  return res.json() as Promise<OrdersPage>;
}

export function OrdersInfiniteList({ status }: { status?: string }) {
  const {
    data, error, status: qStatus, fetchNextPage, hasNextPage, isFetching, isFetchingNextPage,
    fetchPreviousPage, hasPreviousPage, isFetchingPreviousPage, isFetchNextPageError,
  } = useInfiniteQuery({
    // filters are part of the key: a new filter is a new list, starting from page 1
    queryKey: ['orders', 'infinite', { status }] as const,
    queryFn: fetchOrdersPage,
    initialPageParam: null as string | null,                       // first page: no cursor
    getNextPageParam: (lastPage) => lastPage.page_info.next_cursor,      // null -> hasNextPage = false
    getPreviousPageParam: (firstPage) => firstPage.page_info.prev_cursor,
    maxPages: 10, // keep at most 10 pages in memory; older pages are dropped and can be re-fetched
  });

  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = bottom.current;
    // Stop auto-loading after a failed next-page fetch; otherwise the re-created observer fires
    // its first callback, fetches again, fails again... for as long as the sentinel is visible.
    if (!el || !hasNextPage || isFetchNextPageError) return;
    const io = new IntersectionObserver(
      (entries) => {
        // Only one fetch at a time per infinite query (see the TanStack guide on concurrent fetches)
        if (entries.some((e) => e.isIntersecting) && !isFetching) void fetchNextPage();
      },
      { rootMargin: '0px 0px 600px 0px' }, // start loading ~600px before the sentinel is visible
    );
    io.observe(el); // fires once on the next frame with the current state, so a short page keeps loading
    return () => io.disconnect();
  }, [hasNextPage, isFetching, isFetchNextPageError, fetchNextPage]);

  if (qStatus === 'pending') return <p>Loading…</p>;
  // status is also 'error' when only a next/previous page failed; the loaded pages are still in data,
  // so show a full-page error only when there is nothing to show.
  if (!data) return <p role="alert">{error?.message ?? 'Could not load orders'}</p>;

  return (
    <div>
      {hasPreviousPage && (
        <button onClick={() => void fetchPreviousPage()} disabled={isFetching}>
          {isFetchingPreviousPage ? 'Loading…' : 'Load newer'}
        </button>
      )}
      <ul>
        {data.pages.flatMap((page) => page.data).map((o) => (
          <li key={o.id}>#{o.id} · {o.status} · {(o.total_cents / 100).toFixed(2)}</li>
        ))}
      </ul>
      <div ref={bottom} aria-hidden="true" />
      {/* A real button as well: keyboard and assistive-tech users, and a fallback if the observer never fires */}
      {isFetchNextPageError ? (
        <p role="alert">
          Could not load more orders.{' '}
          <button onClick={() => void fetchNextPage()} disabled={isFetching}>Retry</button>
        </p>
      ) : hasNextPage ? (
        <button onClick={() => void fetchNextPage()} disabled={isFetching}>
          {isFetchingNextPage ? 'Loading more…' : 'Load more'}
        </button>
      ) : (
        <p>End of list</p>
      )}
    </div>
  );
}
```

Notes on this example:

- **Why `isFetchNextPageError` is in the guard and the deps (bug fixed after review):** without it, a failed fetch sets `isFetching` back to false, the effect re-creates the observer, its first callback fires (the sentinel is still visible), and the query fetches again. Each attempt runs TanStack's own retries, then fails again, and this repeats for as long as the sentinel is on screen. With the guard, auto-loading stops and an inline **Retry** button calls `fetchNextPage()`.
- **Why the full-page error checks `!data`, not `status === 'error'`:** a failed *next* page also sets `status` to `'error'` while keeping `data`. Checking `status` would replace the loaded list with an error message.
- **Why the effect depends on `isFetching`:** when a fetch ends, the effect re-runs, the new observer fires its first callback, and if the sentinel is still within the margin the next page loads. This closes the "short page never fills the screen" gap.
- **`maxPages` and the previous-page button:** when page 11 arrives, page 1 is dropped from `data.pages`, so `hasPreviousPage` becomes true (the first stored page now has a `prev_cursor`). Dropping rows above the viewport shifts content. Keeping the scroll position steady is a rendering concern, covered in [04](./04-FRONTEND-RENDERING-OPTIMIZATION.md).
- **Key by filters:** a filter change gives a new `queryKey`, a fresh `initialPageParam`, and no reuse of a cursor from another filter. This matches the server rule in [§8.1](#81-what-goes-in-a-cursor). Debouncing a search box that feeds the key is covered in [01](./01-DATA-FETCHING-FUNDAMENTALS.md).
- **Not rendered in a browser:** the type-check proves the API usage. Runtime behaviour such as scroll and observer timing was **not** exercised here.

### When to use / when not to

| Use | Avoid |
|---|---|
| Feeds, timelines, activity logs, chat history (backward), product grids on mobile | Tables where users compare rows across pages or need "page 37" |
| Content consumed in order and rarely revisited | Pages with important footers (the footer keeps running away). Use Load More |
| Touch devices | Results users want to share or bookmark at a position (keyset URLs are possible but not human-friendly) |

### Trade-offs

- **Memory and DOM growth.** Use `maxPages` for data and virtualization for the DOM ([04](./04-FRONTEND-RENDERING-OPTIMIZATION.md)).
- **Restoring the position after "back" navigation** needs the cached pages plus a saved scroll offset (covered in [03](./03-CACHING-AND-STATE-MANAGEMENT.md) and [04](./04-FRONTEND-RENDERING-OPTIMIZATION.md)).
- **Accessibility:** keep a real button ([§14](#14-load-more)), announce loading (`aria-busy`, a polite live region), and keep focus where it is. These are general accessibility practices, not verified against a specific spec in this pass **(unverified)**.
- **Errors:** show an inline retry at the end of the list (`isFetchNextPageError`), not a full-page error. Retry policy is covered in [10](./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md).

---

## 14. Load More

### What

The same data flow as infinite scroll (cursor API + `useInfiniteQuery`), triggered by an **explicit button** instead of a sentinel. The TanStack Query guide's own main example is a Load More button: `disabled={!hasNextPage || isFetching}`, with labels for "Loading more...", "Load More" and "Nothing more to load" ([guide](https://tanstack.com/query/latest/docs/framework/react/guides/infinite-queries)).

### When to use

- The page has content below the list (footer, related items).
- Users should control data use and memory (mobile data, very heavy rows).
- As the accessible fallback inside every infinite scroll ([§13](#13-infinite-scrolling)).

### Implementation

The component in §13 without the `useEffect`/sentinel. The server side is identical. A hybrid is common: auto-load the first 2–3 pages, then switch to a button (recommendation). Implement it by checking `data.pages.length < 3` inside the observer callback.

### Trade-offs

One click per page. It is predictable, has no runaway footer, and is easy to test. It has the same keyset requirements and consistency as infinite scroll.

---

## 15. Virtual pagination

### What

The list **pretends to hold all N rows**: the scrollbar is sized for N, and the user can drag it anywhere. The **data** for a row is fetched only when its page comes into (or near) view. This is different from infinite scroll, where the list grows as you go. Rendering only the visible rows (windowing) belongs to [04](./04-FRONTEND-RENDERING-OPTIMIZATION.md). This section covers the **data** side.

### How it works

1. The scroll height needs a row count. Get an exact count when it is affordable, otherwise an estimate ([§12](#12-total-counts-exact-estimated-capped-or-has-more)), and correct it when the end is reached.
2. The virtualizer reports the visible index range, e.g. rows 41,230–41,270.
3. Map indexes to pages: `page = floor(index / pageSize)`. Fetch each needed page as a separate cached query, and render placeholders until it arrives.
4. Fetching "page 824" directly needs **random access by position**, which is offset (or a hybrid with checkpoints, [§16](#16-hybrid-pagination)). Keyset cannot jump to position 41,230 without walking.

```ts
// Tested: tsc 5.9.3 --strict against @tanstack/react-query 5.107.1 (type-check only; not rendered)
import { useQueries } from '@tanstack/react-query';

/** Virtual pagination: the list knows the row count; pages are fetched only for the rows on screen. */
export function usePagedRows<Row>(opts: {
  key: readonly unknown[];
  pageSize: number;
  visibleRange: { start: number; end: number };            // from the virtualizer (doc 04)
  fetchPage: (pageIndex: number, signal: AbortSignal) => Promise<Row[]>;
}) {
  const first = Math.floor(opts.visibleRange.start / opts.pageSize);
  const last = Math.floor(Math.max(opts.visibleRange.end, opts.visibleRange.start) / opts.pageSize);
  const pageIndexes = Array.from({ length: last - first + 1 }, (_, i) => first + i);

  const results = useQueries({
    queries: pageIndexes.map((pageIndex) => ({
      queryKey: [...opts.key, 'page', pageIndex] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) => opts.fetchPage(pageIndex, signal),
      staleTime: 30_000,
    })),
  });

  const pages = new Map<number, Row[] | undefined>(pageIndexes.map((p, i) => [p, results[i]?.data]));
  /** Row at an absolute index, or undefined while its page loads (render a placeholder row). */
  return (index: number): Row | undefined =>
    pages.get(Math.floor(index / opts.pageSize))?.[index % opts.pageSize];
}
```

`fetchPage(i)` would call `?offset=${i * pageSize}&limit=${pageSize}`. Abort pages that scroll out of view during a fast drag (the `signal` is wired up). Cancellation is covered in [01](./01-DATA-FETCHING-FUNDAMENTALS.md).

### When to use / when not to

- **Use** for spreadsheet-like grids where users drag the scrollbar to "about 70 % down", on data that changes slowly (reports, ledgers, read replicas), or for data already on the client (then no paging is needed at all, see [04](./04-FRONTEND-RENDERING-OPTIMIZATION.md)).
- **Avoid** on fast-changing data: offset positions shift between page fetches, so neighbouring pages can overlap or leave gaps ([§11](#11-consistency-under-concurrent-inserts-deletes-and-updates)). Also avoid it on very large N where deep offsets are slow ([§5](#5-why-deep-offset-is-ooffset-the-evidence)). Consider a snapshot bound (`id <= :max_id_at_open`) to freeze the set while the grid is open.

---

## 16. Hybrid pagination

A hybrid keeps keyset's cost profile for the common move (next/previous) and adds a cheaper form of "jump" or "where am I".

### 16.1 Keyset for next/previous, jump by value

Replace "go to page N" with "go to date / letter / id". Any value is a valid seek key, and the seek costs one B-tree descent:

```sql
-- Tested: PGlite 0.6.3 (PostgreSQL 19.0), 1,000,000 rows
-- "jump to 2 January": start a keyset walk just below (2026-01-02 00:00, +inf)
select id, created_at from orders
where (created_at, id) < ('2026-01-02 00:00', 9223372036854775807)
order by created_at desc, id desc limit 20;
-- Index Only Scan ... rows=20.00, Buffers: shared hit=3 read=1
```

This fits date-ordered data (orders, logs, statements) and A–Z lists. The UI shows a date picker or alphabet bar instead of page numbers.

### 16.2 Keyset plus an approximate page number

Users like "page ~37 of ~312". The **exact** position of a cursor is a count of all rows before it, so it costs O(position):

```text
-- Tested: PGlite 0.6.3, 1,000,000 rows
-- select count(*)/20 + 1 from orders where (created_at, id) >= ('2026-01-01 06:56:40', 100001)
Aggregate
  ->  Index Only Scan using orders_org_created_id_idx on orders (actual ... rows=900000.00)
        Index Searches: 4
Execution Time: 173.138 ms      <- observed in this one PGlite run, not a benchmark
```

(The planner chose the tenant index with 4 index searches. Either way it counted 900,000 entries.) Cheaper approximations, as recommendations:

- **Client-side counter:** the client knows how many pages it has walked from the top. "Page 37" is exact for that session, with no query.
- **Estimated total:** "of ~312" from the planner estimate ([§12](#12-total-counts-exact-estimated-capped-or-has-more)).
- **Position from the key distribution:** for a roughly uniform key (time-ordered ids), `(max_key − cursor_key) / (max_key − min_key) × estimated_total`. This is only approximate and is not tested here.

### 16.3 Offset for shallow pages, keyset beyond

Serve pages 1–10 with offset (cheap at small offsets, and page numbers work). Past a depth cap, switch to cursor-only "Next" links. The 10,000-row offset in [§5.1](#51-offset-vs-keyset-on-the-same-page) read 10,020 entries. Choose the cap from your own `EXPLAIN (ANALYZE, BUFFERS)` measurements, not from this table.

### 16.4 Checkpoint cursors for jumpable keyset

Precompute the boundary keys every *k* rows (for example every 1,000th `(created_at, id)`) in a periodically refreshed table or materialized view. "Page 824" with size 50 then becomes: take checkpoint `floor(824 × 50 / 1000)`, then keyset forward from it for at most 1,000 rows. This gives random access at about O(k) cost, but positions are only as fresh as the last refresh (recommendation, not tested here). Materialized views are covered in [05](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md).

### 16.5 Virtual pagination over offset, bounded by a snapshot

The combination from [§15](#15-virtual-pagination): offset for random access, plus `id <= :max_id_at_open` so that positions stay stable while the grid is open.

---

## 17. Comparison table

*N = matching rows, k = offset (rows skipped), n = page size. "Cost per page" counts index entries or rows the database must read, assuming the recommended index exists. Measured values are from the PGlite runs above, 1,000,000 rows (observed in this one PGlite run, not a benchmark).*

| Strategy | Cost per page (DB) | Deep-page performance | Random access / jump | Total count needed? | Consistency under concurrent writes | DB implications | API shape | Best UI |
|---|---|---|---|---|---|---|---|---|
| **Offset** | O(k + n) | Degrades linearly: 900,020 entries / 18,206 buffers at k = 900,000 | Yes, any page | For "of Y" | **Drifts**: duplicates on insert, skips on delete (tested) | Index on the sort (with tie-breaker) for early stop; deep pages still walk k entries; deferred join cuts heap I/O (3,513 vs 18,206 buffers), not the walk | `?offset&limit`, `Link` first/prev/next/last | Small admin tables |
| **Page-based** | O(k + n) + count | Same as offset | Yes, by page number | Usually, for the last page | Drifts. Page URLs point at moving content | Same as offset + `COUNT(*)` O(N) | `?page&per_page`, `Link` with `last` | Bounded catalogues, reports |
| **Keyset / seek** | O(log N + n) | **Flat**: 20 entries / 4 buffers at the same position | No (yes by *value*) | No; `LIMIT n+1` → has_more | **Stable**: no dups or skips from writes elsewhere. New rows above the cursor need a refresh. Changed sort keys can move | **Composite index (equality filters, sort keys, tie-breaker) required**; without it a full scan + top-N sort (tested). One index per supported sort. Mixed directions need a matching index or an expanded predicate | Internal, usually wrapped in a cursor | Feeds, sync jobs, exports |
| **Cursor (opaque)** | As keyset (or offset if the token hides an offset) | As keyset | No | No | As keyset | As keyset + cursor validation and signing on the server | `?cursor` / `after` / `before`, `next_cursor`, `has_more`, `Link` next/prev | Public APIs, infinite lists |
| **Relay connection** | As keyset | As keyset | No | Optional `totalCount` (costly) | As keyset | As keyset. `hasPreviousPage` may be cheap-but-approximate (spec allows it) | `first/after/last/before`, `edges{cursor,node}`, `pageInfo` | GraphQL clients (Relay, Apollo) |
| **Infinite scroll** | Per page as the underlying technique | Keyset: flat. Offset: degrades as the user scrolls | No | No | Keyset: stable; offset: drifts | As the underlying technique | Cursor API | Feeds, mobile |
| **Load More** | As infinite scroll | As infinite scroll | No | No | As infinite scroll | As infinite scroll | Cursor API | Lists with footers, accessible fallback |
| **Virtual pagination** | O(k + n) per visible page (offset) | Degrades for deep regions | Yes (scrollbar) | **Yes** (scroll height) | Drifts unless snapshot-bounded | Offset costs + a count/estimate; many parallel page requests during fast scrolls | `?offset&limit` per page + total | Spreadsheet-like grids |
| **Hybrid (keyset + jump/approx page)** | O(log N + n) for next/prev and jump-to-value; O(position) only for exact page numbers | Flat for navigation | By value, or via checkpoints | Estimated | Stable for next/prev | Keyset indexes + optional checkpoint table / MV | Cursor + `?from=<date>` | Large admin lists |
| **MongoDB `skip()`** | O(skip + n) | *"will become slower"* as the offset grows ([manual](https://www.mongodb.com/docs/manual/reference/method/cursor.skip/)) | Yes | For "of Y" | Drifts | Compound index for the sort; else in-memory sort (100 MB → disk) | as offset | Small collections |
| **MongoDB range (`$lt` last)** | O(log N + n) with an index (manual: range queries *"can use indexes to avoid scanning unwanted documents"*) | Flat | No | No | Stable | Compound index ending in `_id`; `$or` expansion for ties | as cursor | Large collections |

---

## 18. Choosing a strategy

This chooser covers pagination only. The whole-system decision framework is in [08](./08-PRODUCTION-ARCHITECTURE.md).

```mermaid
flowchart TD
    S["Need to page through a list"] --> Q1{"Will the set stay small, under a few thousand rows?"}
    Q1 -->|yes| OFF["Offset or page-based, with a unique ORDER BY. Exact count is fine"]
    Q1 -->|no| Q2{"Must users jump to an arbitrary position?"}
    Q2 -->|"no, next and previous only"| KS["Keyset query behind an opaque cursor. LIMIT n+1 for has_more"]
    Q2 -->|"yes, by date, name or id"| HY["Hybrid: keyset plus seek to a value"]
    Q2 -->|"yes, by scrollbar position"| VP["Virtual pagination over offset, snapshot-bounded, estimated count"]
    KS --> Q3{"Which UI?"}
    Q3 -->|feed or mobile| IS["Infinite scroll with a sentinel, maxPages, and a Load more fallback"]
    Q3 -->|content below the list| LM["Load More button"]
    Q3 -->|GraphQL| RC["Relay connection: first, after, last, before"]
    Q3 -->|classic table| PN["Prev and Next buttons plus an approximate page number"]
```

---

## 19. Pagination-specific indexing checklist

General indexing (B-tree internals, covering `INCLUDE`, partial and expression indexes, reading `EXPLAIN`) is covered in [05](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md). For pagination specifically:

1. **One composite B-tree per supported list order**: `(equality filters…, sort keys…, unique tie-breaker)`. Example: `(org_id, created_at desc, id desc)`.
2. **The tie-breaker is in both the `ORDER BY` and the index.** Without it, you get skips or duplicates ([§6](#6-stable-sort-order-and-the-unique-tie-breaker)).
3. **Direction:** all-same-direction sorts can use one index in either scan direction. Mixed directions need an index declared with those directions, plus the expanded predicate with a redundant leading bound, or a negated expression key ([§7.3](#73-mixed-sort-directions)).
4. **The `WHERE` must produce an `Index Cond`, not only a `Filter`.** Look for `Index Cond: (… ROW(created_at, id) < ROW(…))` in the plan. A large `Rows Removed by Filter` means a filter column is missing from the index ([§7.5](#75-filters-combined-with-keyset)).
5. **Nullable sort columns:** make them `NOT NULL`, or sort and index a `coalesce(...)` expression ([§7.4](#74-nulls-in-sort-keys)).
6. **Index-only pages** (select only indexed columns) avoid heap visits when the visibility map allows ([index-only scans](https://www.postgresql.org/docs/current/indexes-index-only-scans.html)). This helps the deferred join and narrow list endpoints.
7. **Do not index for every possible sort.** Limit the sortable columns in the UI. For free-form sort and filter combinations on big data, use a search engine ([05](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md), [07](./07-TOOLS-AND-TECHNOLOGY-COMPARISON.md)).
8. **MySQL:** `DESC` index columns are honoured on InnoDB. Prefer the expanded keyset predicate and check `EXPLAIN` for `range` and the full `key_len` ([§7.8](#78-mysql-notes-illustrative)).
9. **MongoDB:** a compound index whose fields and directions match `sort()`, ending in `_id`. Check that `explain()` shows no `SORT` stage ([§10](#10-mongodb-range-based-pagination-vs-skip)).

---

## Related documents

- [01 — Data-Fetching Fundamentals](./01-DATA-FETCHING-FUNDAMENTALS.md): request lifecycle, `AbortController`/cancellation, debouncing search inputs that feed paginated queries, race conditions.
- [03 — Caching and State Management](./03-CACHING-AND-STATE-MANAGEMENT.md): TanStack Query cache (`staleTime`/`gcTime`), invalidating infinite queries after mutations, Apollo `relayStylePagination` merging, URL state for filters and cursors.
- [04 — Frontend Rendering Optimization](./04-FRONTEND-RENDERING-OPTIMIZATION.md): virtualization of long and infinite lists, scroll-position restoration, skeleton and loading states.
- [05 — Backend and Database Optimization](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md): general indexing, `EXPLAIN`, covering and partial indexes, materialized views, server-side filtering and sorting, DataLoader.
- [06 — Real-time and Streaming](./06-REALTIME-AND-STREAMING-DATA.md): pushing new rows to the top of a list, streaming large exports instead of paging.
- [08 — Production Architecture](./08-PRODUCTION-ARCHITECTURE.md): the decision framework and how SATURN's lists map to these strategies.
- [10 — Anti-patterns and Best Practices](./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md): retry policy for failed page loads, error and empty states.

---

## Sources

All of the following were fetched while this document was written (2026-12-12).

### Tier 1 — official documentation and specifications

- PostgreSQL — LIMIT and OFFSET: https://www.postgresql.org/docs/current/queries-limit.html
- PostgreSQL — Sorting rows (ORDER BY, NULLS FIRST/LAST): https://www.postgresql.org/docs/current/queries-order.html
- PostgreSQL — Indexes and ORDER BY: https://www.postgresql.org/docs/current/indexes-ordering.html
- PostgreSQL — Row and array comparisons (row constructor comparison, §9.26.5): https://www.postgresql.org/docs/current/functions-comparisons.html
- PostgreSQL — Using EXPLAIN: https://www.postgresql.org/docs/current/using-explain.html
- PostgreSQL — Row estimation examples (`pg_class.reltuples`): https://www.postgresql.org/docs/current/row-estimation-examples.html
- PostgreSQL — Index-only scans and covering indexes: https://www.postgresql.org/docs/current/indexes-index-only-scans.html
- PostgreSQL — DECLARE (SQL cursors): https://www.postgresql.org/docs/current/sql-declare.html
- MySQL 8.4 — LIMIT query optimization: https://dev.mysql.com/doc/refman/8.4/en/limit-optimization.html
- MySQL 8.4 — Row constructor expression optimization: https://dev.mysql.com/doc/refman/8.4/en/row-constructor-optimization.html
- MySQL 8.4 — Range optimization (row constructor `IN()`): https://dev.mysql.com/doc/refman/8.4/en/range-optimization.html
- MySQL 8.4 — Descending indexes: https://dev.mysql.com/doc/refman/8.4/en/descending-indexes.html
- MongoDB — `cursor.skip()`: https://www.mongodb.com/docs/manual/reference/method/cursor.skip/
- MongoDB — `cursor.sort()`: https://www.mongodb.com/docs/manual/reference/method/cursor.sort/
- GraphQL Cursor Connections Specification: https://relay.dev/graphql/connections.htm
- TanStack Query v5 — Infinite queries guide: https://tanstack.com/query/latest/docs/framework/react/guides/infinite-queries
- TanStack Query v5 — `useInfiniteQuery` reference: https://tanstack.com/query/latest/docs/framework/react/reference/functions/useInfiniteQuery (the old `/reference/useInfiniteQuery` URL redirects here)
- MDN — Intersection Observer API: https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API
- MDN — `IntersectionObserver.observe()`: https://developer.mozilla.org/en-US/docs/Web/API/IntersectionObserver/observe
- W3C — Intersection Observer (Working Draft, 18 Oct 2023): https://www.w3.org/TR/intersection-observer/
- IETF RFC 8288 — Web Linking: https://www.rfc-editor.org/rfc/rfc8288.html
- IETF RFC 4648 — Base16, Base32, Base64 encodings (§5 base64url): https://www.rfc-editor.org/rfc/rfc4648.html
- IANA — Link Relations registry: https://www.iana.org/assignments/link-relations/link-relations.xhtml
- Apollo Client — Cursor-based pagination: https://www.apollographql.com/docs/react/pagination/cursor-based
- Vendor API docs used as real-world shapes: GitHub REST pagination https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api · Stripe pagination https://docs.stripe.com/api/pagination · Shopify GraphQL pagination https://shopify.dev/docs/api/usage/pagination-graphql

### Tier 2 — engineering references

- Markus Winand, *Use The Index, Luke* — "We need tool support for keyset pagination" (no-offset): https://use-the-index-luke.com/no-offset
- Markus Winand, *Use The Index, Luke* — "Paging Through Results" (seek method, row values per database): https://use-the-index-luke.com/sql/partial-results/fetch-next-page
- PostgreSQL wiki — Count estimate: https://wiki.postgresql.org/wiki/Count_estimate (community wiki of the PostgreSQL project; Tier 2)

### Tier 3 — community

None used.

---

## Open questions / unverified

1. **MySQL 8.4 and `(a, b) < (?, ?)` without an equality prefix.** The MySQL manual documents reduced index use when the row constructor does not cover an index prefix, and range access only for `IN()` row constructors. Use The Index, Luke says MySQL cannot use row values as an index access predicate, but the page is not dated against 8.4. Not tested (no MySQL available). Check with `EXPLAIN` on the target version.
2. **MySQL `LIMIT offset, count` syntax** is stated from general knowledge. The fetched page does not discuss OFFSET.
3. **MongoDB `$or` keyset expansion:** whether the planner produces tight index bounds for the tie-breaker form in §10 was not tested.
4. **Accessibility guidance for infinite scroll** (`aria-busy`, live regions, keeping focus) is general practice and was not verified against WAI-ARIA in this pass.
5. **Runtime behaviour of the React example** (observer timing, scroll jumps when `maxPages` drops pages) was only type-checked, not run in a browser.
6. **Planner-estimate accuracy on real, correlated data** may be much worse than the about 1 % seen on uniform synthetic data.
7. **PGlite vs server PostgreSQL:** the plan shapes are expected to match a server build of the same major version, but timings and buffer counts (including the `written=` counts caused by PGlite's small buffer pool) will differ.

---

## Appendix A: test files and what they showed

All files are in the session scratchpad at `/private/tmp/claude-502/s/809429022100/scratchpad/doc02-sql/` and run with `node /private/tmp/claude-502/s/809429022100/scratchpad/pgcheck/run-sql.mjs <file>`. They are not part of the repository and do not touch any real database.

| File | Rows | Showed |
|---|---:|---|
| `01-offset-vs-keyset.sql` | 1,000,000 | OFFSET 0 / 10,000 / 900,000 walk 20 / 10,020 / 900,020 entries. Keyset at the 900,000 position walks 20 (same rows, 0 differences). Keyset without its index → Seq Scan + top-N sort, 900,000 rows filtered. |
| `02-ties-nulls-consistency.sql` | 10 | Non-unique keyset skips (`<`) or duplicates (`<=`) tied rows. The tie-breaker fixes it. A NULL in a row comparison yields NULL, so the row vanishes, and `coalesce` fixes it. Offset duplicates on insert and skips on delete. Keyset does neither. |
| `03-filters-backward-mixed.sql` | 1,000,000 | A rare filter not in the index → 18,981 rows removed by filter. A `(status, created_at, id)` index → pure `Index Cond`. Tenant-leading index. Backward page = `Index Only Scan Backward` + 20-row sort. Mixed ASC/DESC: plain OR = no seek (500,001 filtered), OR + redundant bound = seek, negated expression index = seek, same rows. |
| `04-counts-deferred-hybrid.sql` | 1,000,000 | `COUNT(*)` reads every entry (1,000,000 and 333,334). `reltuples` = 1,000,000. EXPLAIN estimate ~66–67k (varies per ANALYZE sample) vs exact 66,667. Capped count reads 1,001. `LIMIT 21` reads 21. Deferred join 3,513 vs 18,206 buffers but still 900,020 entries. Jump-to-date reads 20. Exact page number of a deep cursor counts 900,000. |
| `05-window-count.sql` | 1,000,000 | `count(*) over ()` with `LIMIT 20` reads 1,000,000 entries and spills about 25 MB to disk. Without it: 20 entries, 4 buffers. |
| `ts/test.ts` (+ `cursor.ts`, `list-orders.ts`, `relay.ts`) | 5,000 | Full forward walks equal one big `ORDER BY` (2,500 and 833 rows). Backward pages equal forward pages. Tampered cursors and changed filters or tenant are rejected. A `Date`-based cursor lost 33 of 2,500 rows (microsecond truncation). After the review fix: `limit` NaN/2.5 falls back to 20. Junk-suffixed, three-part, array, number and garbage cursors are rejected. Output timestamps are ISO. The Relay resolver rejects negative/fractional `first` and mixed pairs, and its `first/after` and `last/before` walks both equal the full order. Type-checked with `tsc --strict`, including `pg.Pool`/`PoolClient` assignability. The reviewer's `review02/nan-test.ts` also passes (NaN/2.5 give 20 rows; `sig+"!!"` rejected). |
| `react/OrdersInfiniteList.tsx`, `react/usePagedRows.ts` | — | Type-check only (`tsc --strict`, `@tanstack/react-query` 5.107.1, `@types/react` 18.3.31). A negative test confirmed the types resolve. Re-checked after the retry-loop fix (`isFetchNextPageError` guard, Retry button, `!data` error check). |
