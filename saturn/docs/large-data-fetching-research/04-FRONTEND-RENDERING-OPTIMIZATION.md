# 04 — Frontend Rendering Optimization

**Scope.** This document covers how to *render* large data in the browser without freezing it: virtualization (windowing) of lists, infinite lists, tables, rows and columns; the libraries that do it (TanStack Virtual, React Virtuoso, react-window, AG Grid, and TanStack Table on the rendering side); React's own tools (`memo`, `useMemo`, `useCallback`, the React Compiler, keys, state colocation, code splitting with `lazy` and Suspense, transitions and deferred values); the browser's costs (large DOM, layout thrashing, long tasks, `content-visibility`); work off the main thread (Web Workers, transferable buffers, OffscreenCanvas); large client-side datasets in IndexedDB; memory; client-side search, filter and sort of in-memory data; and the UI states around all of it (skeleton, empty, partial, error boundaries). How the data is *fetched* is in [01](./01-DATA-FETCHING-FUNDAMENTALS.md) and [02](./02-PAGINATION-AND-INFINITE-SCROLLING.md); how it is *measured* is in [09](./09-PERFORMANCE-BENCHMARKING.md); retry policy is in [10](./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md).

**Last verified:** 2026-12-12

**Versions covered**

| Component | Version checked here | Notes |
|---|---|---|
| React | 18.3.1 runtime with `@types/react` 18.3.32 (SATURN's version); React 19.3.1 is npm `latest` | APIs that need React 19 are marked **React 19 only** |
| React Router | 7.18.7 (SATURN uses 7); 8.5.4 is npm `latest` | Only route `lazy` is used here |
| TanStack Virtual | `@tanstack/react-virtual` 3.14.34 (released 2026-12-10) | |
| TanStack Table | **9.3.1 is `latest`** (9.0.0 released 2026-08-04); 8.21.3 is the last v8 | The research plan's baseline said v8. v9 is now current, so both are covered |
| TanStack Query | `@tanstack/react-query` 5.108.7 | |
| React Virtuoso | `react-virtuoso` 4.18.26 | |
| react-window | **2.5.5** (v2.0.0 released 2025-08-28); `react-window-infinite-loader` 2.0.2 | v2 has a new API (`List`, `rowComponent`) |
| AG Grid | `ag-grid-community` / `ag-grid-react` 37.0.0 | |
| React Compiler | `babel-plugin-react-compiler` 1.0.0 (released 2025-10-07) | |
| Browser support | `@mdn/browser-compat-data` 8.1.13 (2026-12-10) | Support claims below come from this data set |
| TypeScript / Node | `tsc` 5.9.3; Node 24.19.0 | |

> **How to read the code labels.** `// Tested: tsc …` means the block was type-checked with `tsc --noEmit --strict` against the real packages listed (React 18 types), and was **not** rendered in a browser. `// Tested: node …` means the block was executed with Node 24.19.0, and its assertions passed. Every timing in this document was observed **once on one developer laptop (Apple M4 Pro, Node 24)**. It is not a benchmark, and a mid-range phone will be several times slower. `// Illustrative` means not executed. The test files are listed in [Appendix A](#appendix-a-test-files-and-what-they-showed).

**Five findings that change how you would write this code today**

1. **TanStack Table v9 is the current major** (`useTable` + a required `features` option instead of `useReactTable` + `getCoreRowModel()`). Its `<FlexRender>` component **does not type-check with `@types/react` 18**. The `flexRender()` function does. This was tested here: the component fails with React 18 types and passes with React 19 types. See [§3.5](#35-tanstack-table-v9-and-v8).
2. **react-window v2 replaced the v1 API.** `FixedSizeList` and `VariableSizeList` are gone. There is one `List` with `rowComponent` and `rowProps`, plus `useDynamicRowHeight` for measured rows. See [§3.3](#33-react-window-v2).
3. **TanStack Virtual: `measureElement: undefined` does not turn measuring off.** The core drops `undefined` options and uses its default measurer. To skip measuring, do not attach the ref. This was found by reading the 3.14.34 source. See [§2.3](#23-measuring-dynamic-row-heights).
4. **The official "virtualized infinite scrolling" examples (TanStack Virtual and TanStack Table) do not stop after a failed page.** Once the server fails, the fetch-more effect calls `fetchNextPage()` again after every render. The integrated example in [§4](#4-integrated-example-a-100k-row-server-paged-table) guards this, and the guard is tested.
5. **The React Compiler works on React 18** with `target: '18'` plus the `react-compiler-runtime` package ([react.dev](https://react.dev/reference/react-compiler/target)). TanStack Table v9 calls itself the first Table version compatible with the compiler.

---

## Table of contents

1. [Why large lists are slow: the cost model](#1-why-large-lists-are-slow-the-cost-model)
2. [Virtualization (windowing)](#2-virtualization-windowing)
3. [Libraries](#3-libraries)
4. [Integrated example: a 100k-row server-paged table](#4-integrated-example-a-100k-row-server-paged-table)
5. [React rendering](#5-react-rendering)
6. [The browser: DOM size, layout, long tasks](#6-the-browser-dom-size-layout-long-tasks)
7. [Off the main thread: Web Workers and OffscreenCanvas](#7-off-the-main-thread-web-workers-and-offscreencanvas)
8. [Large client-side datasets and memory](#8-large-client-side-datasets-and-memory)
9. [Client-side search, filter and sort of in-memory data](#9-client-side-search-filter-and-sort-of-in-memory-data)
10. [UI states: loading, empty, partial, error](#10-ui-states-loading-empty-partial-error)
11. [Choosing a fix](#11-choosing-a-fix)
12. [Related documents](#related-documents)
13. [Sources](#sources)
14. [Open questions / unverified](#open-questions--unverified)
15. [Appendix A: test files and what they showed](#appendix-a-test-files-and-what-they-showed)

---

## 1. Why large lists are slow: the cost model

A list of N rows costs at four layers. Each layer has its own fix, and fixing the wrong one does nothing.

| Layer | What grows with N | Symptom | Fix (section) |
|---|---|---|---|
| **Network and parse** | Bytes transferred; `JSON.parse` time on the main thread | Long wait before anything renders; a freeze when the response lands | Fetch less ([02](./02-PAGINATION-AND-INFINITE-SCROLLING.md), [05](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md)); stream ([06](./06-REALTIME-AND-STREAMING-DATA.md)); parse in a worker ([§7.3](#73-large-json-parse-cost)) |
| **JavaScript (React)** | Components rendered and reconciled per update | Typing or clicking lags; long tasks in the Performance panel | Render fewer components (virtualize, [§2](#2-virtualization-windowing)); skip unchanged ones ([§5.2](#52-memo-usememo-usecallback)); make updates non-urgent ([§5.6](#56-concurrent-rendering-transitions-and-deferred-values)) |
| **Browser rendering** | DOM nodes: style recalculation, layout, paint | Slow first paint; slow next frame after any interaction | Fewer nodes ([§2](#2-virtualization-windowing)); skip off-screen rendering ([§6.3](#63-content-visibility-and-contain-intrinsic-size)); avoid forced layouts ([§6.2](#62-layout-thrashing)) |
| **Memory** | Row objects, DOM nodes, caches | The tab gets slower over a session, or crashes on phones | Cap caches ([§8.3](#83-memory-management)); virtualize; do not keep detached nodes |

The browser side is documented. Lighthouse warns when the body element has *"more than ~800 nodes"* and errors at *"more than ~1,400 nodes"* ([Chrome for Developers](https://developer.chrome.com/docs/lighthouse/performance/dom-size)). For React, the same page advises: *Use a "windowing" library like react-window to minimize the number of DOM nodes created if you are rendering many repeated elements on the page*. A 1,000-row table with 8 cells per row already has more than 9,000 elements. web.dev ties DOM size to responsiveness. When a page's DOM is large, the work to render an update *"can result in very costly layout, styling, compositing, and paint work"*, which is part of Interaction to Next Paint (INP) ([web.dev, DOM size and interactivity](https://web.dev/articles/dom-size-and-interactivity)). Measuring INP and reading a Performance trace are covered in [09](./09-PERFORMANCE-BENCHMARKING.md).

**The rule this document follows.** Measure first, then fix the layer that is actually slow. The decision flow in [§11](#11-choosing-a-fix) turns this into steps.

---

## 2. Virtualization (windowing)

### What

Virtualization (also called windowing) renders only the items inside, or near, the visible part of a scroll container. A spacer element keeps the scrollbar sized for all N items. As the user scrolls, items that leave the window are removed and items that enter it are added. The DOM holds about `viewport / rowHeight + 2 × overscan` rows, whatever N is.

### How it works

Every virtualizer, whatever its API, does the same five things:

1. **A scroll container with a fixed size**: an element with `overflow: auto` and a height, or the window itself.
2. **A spacer**: an inner element whose height is the total size of all items (`Σ size(i)`). This is what makes the scrollbar honest. TanStack Virtual calls it `getTotalSize()`.
3. **The visible range**: from `scrollTop` and the viewport height, find the first and the last item that intersect the viewport. With item offsets stored as prefix sums, the first item is a binary search (O(log N)), and the last one is a short walk. TanStack Virtual 3.14.34 does exactly this (`calculateRangeImpl` uses `findNearestBinarySearch` over the measured starts; read in the published `virtual-core` source).
4. **Overscan**: render a few extra items before and after the range, so fast scrolling shows fewer blank gaps. TanStack Virtual: *"The default value is `1`"*. AG Grid renders 10 rows before and 10 after by default, *"thus 20 additional rows get rendered"* ([AG Grid DOM virtualisation](https://www.ag-grid.com/react-data-grid/dom-virtualisation/)).
5. **Positioning**: each rendered item is placed at its offset with `position: absolute` and `transform: translateY(start)` (or `top`). Alternatively the whole rendered block is moved once (see "block translation" below), or spacer elements are used before and after it (common for table columns).

```mermaid
flowchart TB
    subgraph SC["Scroll container: fixed height, overflow auto"]
        direction TB
        S1["Spacer height = total size of all N items"]
        subgraph RW["Rendered window: the only items in the DOM"]
            direction TB
            O1["Overscan rows above"]
            V["Visible rows: those intersecting scrollTop to scrollTop + viewport height"]
            O2["Overscan rows below"]
        end
    end
    SCROLL["scroll event or ResizeObserver"] --> CALC["Compute range: binary search on prefix-sum offsets"]
    CALC --> RW
    RW --> MEAS["Measure mounted rows, update sizes and offsets, correct scrollTop if a row above the viewport changed"]
    MEAS --> CALC
```

The core of that model fits in a few lines, and it can be tested without a browser:

```ts
// Tested: node 24.19.0 (built-in type stripping) — see test-window-math.ts
// The core of every virtualizer: item offsets from sizes, a binary search for the
// first visible item, a linear walk for the last, then overscan on both sides.

export interface Layout {
  starts: Float64Array; // starts[i] = sum of sizes[0..i-1]
  sizes: Float64Array;
  total: number; // the height of the spacer element
}

export function buildLayout(count: number, sizeOf: (i: number) => number, gap = 0): Layout {
  const starts = new Float64Array(count);
  const sizes = new Float64Array(count);
  let offset = 0;
  for (let i = 0; i < count; i++) {
    starts[i] = offset;
    sizes[i] = sizeOf(i);
    offset += sizes[i]! + (i < count - 1 ? gap : 0);
  }
  return { starts, sizes, total: offset };
}

/** Index of the last item whose start is <= offset (O(log n)). */
export function findFirstVisible(layout: Layout, scrollTop: number): number {
  let lo = 0, hi = layout.starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (layout.starts[mid]! <= scrollTop) lo = mid; else hi = mid - 1;
  }
  return lo;
}

export interface Range { start: number; end: number } // inclusive indexes

export function visibleRange(layout: Layout, scrollTop: number, viewport: number, overscan: number): Range {
  const n = layout.starts.length;
  if (n === 0) return { start: 0, end: -1 };
  const first = findFirstVisible(layout, scrollTop);
  let last = first;
  while (last < n - 1 && layout.starts[last]! + layout.sizes[last]! < scrollTop + viewport) last++;
  return { start: Math.max(0, first - overscan), end: Math.min(n - 1, last + overscan) };
}

/**
 * After an item is measured, every later start shifts by delta. If the item starts
 * above the current scroll position, the scroll position must shift by the same
 * delta, or the rows on screen jump. Returns the corrected scrollTop.
 */
export function applyMeasurement(layout: Layout, index: number, measured: number, scrollTop: number): number {
  const delta = measured - layout.sizes[index]!;
  if (delta === 0) return scrollTop;
  layout.sizes[index] = measured;
  for (let i = index + 1; i < layout.starts.length; i++) layout.starts[i]! += delta;
  layout.total += delta;
  return layout.starts[index]! < scrollTop ? scrollTop + delta : scrollTop; // only items above the viewport top
}
```

The test ([Appendix A](#appendix-a-test-files-and-what-they-showed)) checks a 100,000-row list with 36 px rows and a 600 px viewport. At `scrollTop = 1,000,000` the first visible row is 27,777, and only **28 of 100,000 rows** are rendered with overscan 5. A row above the viewport that grows from 36 to 100 px moves `scrollTop` by +64, so the same row stays at the top. A row below the viewport does not move it.

**Block translation.** Instead of positioning every row, you can position one wrapper at the first item's `start` and let the rows flow inside it. TanStack Virtual's docs recommend this for smooth scrolling: *"the preferred layout strategy for smooth scrolling is **block translation** — translate the entire rendered block using the first item's `start` offset, rather than positioning each item independently with absolute positioning"* ([Virtualizer API](https://tanstack.com/virtual/latest/docs/api/virtualizer)). The `NotesList` example in [§3.1](#31-tanstack-virtual-v3) uses it.

### When to use

- More rows than the screen shows, where each row is non-trivial (tables, cards, rows with inputs). As a **recommendation**, start measuring at a few hundred rows. Lighthouse's 800/1,400-node thresholds are reached quickly by table rows.
- Infinite lists that keep growing ([02 §13](./02-PAGINATION-AND-INFINITE-SCROLLING.md#13-infinite-scrolling)): without virtualization the DOM grows with every page.
- Wide grids with many columns: virtualize columns too ([§2.6](#26-kinds-of-virtualization)).

### When not to

- **Small lists.** TanStack Table's guide: *"For small tables, normal rendering is simpler and usually preferable."* ([virtualization guide](https://tanstack.com/table/latest/docs/framework/react/guide/virtualization)). Under a few hundred simple rows, render plainly and measure before adding anything.
- **Content that must be found with find-in-page, read by search engines, or printed.** Rows that are not in the DOM cannot be found, indexed or printed ([§2.8](#28-accessibility-and-find-in-page)). Alternatives: `content-visibility: auto` for long document-like pages ([§6.3](#63-content-visibility-and-contain-intrinsic-size)); server-rendered pages with links to page 2, 3… for SEO ([01 §3](./01-DATA-FETCHING-FUNDAMENTALS.md#3-rendering-strategies-csr-ssr-ssg-isr-streaming-ssr)); a print view or a server export (CSV, PDF, [06](./06-REALTIME-AND-STREAMING-DATA.md)).
- **As a replacement for server-side paging.** *"Virtualization is not a replacement for server-side pagination, filtering, or sorting. If the data is virtualized on the client, the data still needs to exist on the client."* ([TanStack Table virtualization guide](https://tanstack.com/table/latest/docs/framework/react/guide/virtualization)).
- **Pages of 25–50 rows, or users who compare pages and jump to page N.** There is nothing to window. Use classic pagination ([02](./02-PAGINATION-AND-INFINITE-SCROLLING.md)).

### Trade-offs and limitations

| You gain | You pay |
|---|---|
| A DOM of constant size; fast first render and fast updates | More code: scroll container, spacer, positioning, keys |
| Memory for DOM nodes stays flat | Row data still sits in memory (cap it, [§8.3](#83-memory-management)) |
| Smooth scrolling through 100k+ rows | Blank flashes on very fast scrolls (tune overscan) |
| | Variable heights need measuring, and the scrollbar "settles" as rows are measured |
| | Find-in-page, print and SEO see only the rendered rows |
| | Screen readers need `aria-rowcount`/`aria-rowindex` ([§2.8](#28-accessibility-and-find-in-page)); native `<table>` layout needs CSS changes ([§2.5](#25-sticky-headers-and-table-layout)) |

### 2.3 Measuring dynamic row heights

When rows wrap (long customer names, notes, addresses), their height is unknown until rendered. Virtualizers handle this in three steps:

1. **Estimate.** Lay out unmeasured items with `estimateSize(index)`. TanStack Virtual: *"If you are dynamically measuring your elements, it's recommended to estimate the largest possible size (width/height, within comfort) of your items. This will help the virtualizer calculate more accurate initial positions."*
2. **Measure on mount.** Attach `virtualizer.measureElement` as the row's `ref` and put `data-index={index}` on the element. The virtualizer reads the size (by default with `getBoundingClientRect()`, or the `ResizeObserver` entry's `borderBoxSize`) and keeps observing it. The docs: *"Call it each time an item's element mounts, not later."*
3. **Correct the scroll position.** When an item *above* the viewport turns out bigger or smaller than estimated, every later offset shifts. The virtualizer moves `scrollTop` by the same delta so that the rows on screen stay put. By default it *"applies this correction only when the user is **not** scrolling backward, which avoids the well-known "items jump while scrolling up" jank"* (`shouldAdjustScrollPositionOnItemSizeChange`, [Virtualizer API](https://tanstack.com/virtual/latest/docs/api/virtualizer)).

Other libraries:

- **React Virtuoso** measures automatically. Its site says variable-sized items work *"without manual measurements or hard-coded heights"* ([virtuoso.dev](https://virtuoso.dev/)), and it *"observes item size changes via ResizeObserver and readjusts automatically"* ([React Virtuoso overview](https://virtuoso.dev/react-virtuoso/)). The same page warns: *"Setting **CSS margins** to the content or the item elements is the Kryptonite of Virtuoso's content measuring mechanism"*. Use padding instead.
- **react-window v2**: pass `rowHeight={useDynamicRowHeight(...)}`. The docs warn: *"Dynamic row heights are not as efficient as predetermined sizes. It's recommended to provide your own height values if they can be determined ahead of time."* `Grid` cells cannot be measured: *"Unlike `List` rows, `Grid` cell sizes must be known ahead of time."* ([react-window README](https://github.com/bvaughn/react-window)).

**Two pitfalls found while writing this document:**

- **Firefox and `<tr>` borders.** TanStack Table's guide says its examples *"skip dynamic row measurement in Firefox because Firefox can measure table border height differently"*. The official example does this with `measureElement: isFirefox ? undefined : fn`. In `virtual-core` 3.14.34 the options merge skips `undefined` values (`if (v !== void 0) merged[key] = v`), so the **default measurer is still used**, and rows are still measured in Firefox. To really skip it, do not attach the ref: `ref={measure ? virtualizer.measureElement : undefined}`. This was found by reading the published source and was **not** run in Firefox.
- **Unstable `getItemKey`.** The docs say the virtualizer *"automatically invalidates its measurement cache when measurement-affecting options change"* and advise memoizing `getItemKey`. Base it on a memoized data array, not on a value that is rebuilt on every render.

### 2.4 Scroll anchoring, prepends and restoring the position

- **Content above the list changes height** (a banner closes, an image loads). Chromium and Firefox keep the rows in place with native scroll anchoring (CSS `overflow-anchor`). TanStack Virtual's docs say *"Safari does not support it"* and give a `ResizeObserver` fallback ([`scrollMargin`](https://tanstack.com/virtual/latest/docs/api/virtualizer)). **Conflict:** MDN's browser-compat-data 8.1.13 lists `overflow-anchor` as supported from **Safari 27**. Treat Safari 26 and earlier as unsupported, and test your target versions.
- **Prepending items** (chat history, "load newer", or `maxPages` dropping pages at the other end, [02 §13](./02-PAGINATION-AND-INFINITE-SCROLLING.md#13-infinite-scrolling)). TanStack Virtual: *"Set `anchorTo: 'end'` for chat, logs, and reverse/inverted feeds"*. It keeps the visible item stable when older items are prepended, which needs *"a stable `getItemKey` based on each item's persistent id"*. React Virtuoso uses `firstItemIndex` for *"inverse infinite scrolling"* ([Virtuoso API](https://virtuoso.dev/react-virtuoso/api-reference/virtuoso/)).
- **Coming back to a list** (Back button). Cached pages come from TanStack Query ([03](./03-CACHING-AND-STATE-MANAGEMENT.md)). The scroll position and the measured sizes come from the virtualizer: `takeSnapshot()` returns measured items, and they are passed back as `initialMeasurementsCache` together with `initialOffset`, *"to land users at the same position without re-measuring everything from scratch"* ([Virtualizer API](https://tanstack.com/virtual/latest/docs/api/virtualizer)).
- **Jumping to a row** (`scrollToIndex`). With dynamic sizes the target moves while rows are measured. TanStack Virtual keeps correcting, and the `onSettled(reached)` callback tells you when it is done.

### 2.5 Sticky headers and table layout

- **Sticky table header:** `position: sticky; top: 0` on `<thead>` inside the scroll container. This is pure CSS and needs no virtualizer support.
- **Native table layout vs absolute rows.** TanStack Table's guide: *"Native table layout does not work well with dynamic-height virtual rows that are positioned independently."* Its examples use `display: grid` on `<table>`, `<thead>` and `<tbody>`, `display: flex` on `<tr>`, and fixed widths per cell from `column.getSize()` ([virtualization guide](https://tanstack.com/table/latest/docs/framework/react/guide/virtualization)). Some browsers may drop native table semantics when a table element's `display` is changed, so the integrated example adds explicit roles **(unverified which browsers do this today)**.
- **Sticky group headers inside a virtual list:** React Virtuoso's `GroupedVirtuoso` renders *"Groups of items with sticky group headers"* ([overview](https://virtuoso.dev/react-virtuoso/)). With TanStack Virtual, `rangeExtractor` is the hook for always rendering extra indexes: *"This is useful if you need to add or remove items from the virtualizer manually regardless of the visible range, eg. rendering sticky items, headers, footers, etc."*

### 2.6 Kinds of virtualization

| Kind | What is windowed | Typical tool | Notes |
|---|---|---|---|
| **List** | Rows of one column | TanStack `useVirtualizer`, `Virtuoso`, react-window `List` | The base case |
| **Infinite list** | Rows, and the data grows as you reach the end | Virtualizer + `useInfiniteQuery` ([§4](#4-integrated-example-a-100k-row-server-paged-table)), Virtuoso `endReached`, react-window `useInfiniteLoader` | Data fetching: [02 §13](./02-PAGINATION-AND-INFINITE-SCROLLING.md#13-infinite-scrolling) |
| **Virtual pagination** | Rows of a list sized for the full count, with data fetched per visible page | Virtualizer range → page index ([02 §15](./02-PAGINATION-AND-INFINITE-SCROLLING.md#15-virtual-pagination)), AG Grid infinite row model | The scrollbar can jump anywhere |
| **Table rows** | `<tr>`s | TanStack Table + Virtual, `TableVirtuoso`, AG Grid | CSS grid/flex layout ([§2.5](#25-sticky-headers-and-table-layout)) |
| **Columns** | Cells across one row (horizontal) | TanStack `horizontal: true` + spacer cells; AG Grid column virtualisation | AG Grid also renders columns *"within 200px either side of the visible set"* |
| **2-D grid** | Rows and columns | Two TanStack virtualizers (row + column), react-window `Grid`, AG Grid | Needs `indexAttribute` when one element is measured by both ([§3.5](#35-tanstack-table-v9-and-v8)) |
| **Masonry / lanes** | Items in N columns of uneven height | TanStack `lanes`, Virtuoso Masonry | Items go to the shortest lane |
| **Window scrolling** | The page scrolls, not a box | `useWindowVirtualizer`, Virtuoso `useWindowScroll`, react-window `scrollElement="window"` | Use `scrollMargin` for content above the list |

### 2.7 DOM recycling: what libraries actually do

*Classic* DOM recycling (as in native mobile list views) keeps a fixed pool of row elements and rewrites their content as you scroll, so no element is created or destroyed. **React virtualizers mostly do not do that.** They render `items.map(item => <Row key={…} />)`, and React does the rest:

- An item that leaves the range is **unmounted** (its DOM node is removed and its component state is lost). An item that enters is **mounted** fresh.
- What decides reuse is the React `key`. TanStack Virtual's default key is the index: *"The default functionality of this function is to return the index of the item, but you should override this when possible to return a unique identifier for each item across the entire set."* react-window: *"Lists use the row index as a `key` by default."*
- **Index keys cause accidental recycling.** After a re-sort, the row with key `0` now shows a different record, and React keeps its DOM node *and its component state* (an open menu, a checkbox, a text input). react-window's docs say: *"Custom keys can ensure better UX for sortable or filterable lists, particularly if your row components are stateful."* React's own docs: index keys *"often [lead] to subtle and confusing bugs"*, and random keys cause *"all your components and DOM being recreated every time"* ([Rendering lists](https://react.dev/learn/rendering-lists)). Use the record's id.
- **TanStack Virtual's `directDomUpdates`** (React adapter) is the closest thing to recycling-style optimization. It writes positions straight to the DOM and *"only re-renders when the visible index range or `isScrolling` changes"*. Rows are still mounted and unmounted by range.
- **AG Grid** renders its own DOM. Its docs show rows and columns being *inserted and removed* as the grid scrolls ([DOM virtualisation](https://www.ag-grid.com/react-data-grid/dom-virtualisation/)). Whether it reuses row elements internally was not verified **(unverified)**.

**Recommendation:** treat every virtual row as short-lived. Keep row state (selection, expanded, edit drafts) outside the row, keyed by id: in the table state, a store, or the URL ([03](./03-CACHING-AND-STATE-MANAGEMENT.md)). Do not rely on recycling for performance. Rely on a small DOM.

### 2.8 Accessibility and find-in-page

What virtualization breaks, and the documented remedies:

| Problem | Why | Remedy (source) |
|---|---|---|
| Screen readers announce "row 3 of 40" when there are 100,000 | They count the rows in the DOM | `aria-rowcount` on the table: *"If the total number of rows is not known, include `aria-rowcount="-1"`"*, and `aria-rowindex` on each row ([MDN aria-rowcount](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Attributes/aria-rowcount), [aria-rowindex](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Attributes/aria-rowindex)) |
| The same for lists | Same | `aria-setsize` and `aria-posinset` on each item; `-1` if the size is unknown ([MDN aria-setsize](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Attributes/aria-setsize)) |
| react-window rows not recognized as rows | — | *"Spread `ariaAttributes` onto the row element; they identify it as a row (e.g. so that dynamic row heights are measured reliably)"* ([react-window](https://github.com/bvaughn/react-window)) |
| Browse mode cannot read rows that are not rendered | They are not in the DOM | AG Grid: *"Keep virtualisation on."* It exposes position in the full row and column count. Turning virtualisation off *"lets a screen reader's browse mode read every row, but slows large grids down, so only consider it for small datasets"* ([AG Grid accessibility](https://www.ag-grid.com/react-data-grid/accessibility/)) |
| Find-in-page (Ctrl+F / Cmd+F) misses rows | The text is not in the DOM | Provide an in-app search that filters the data ([§9](#9-client-side-search-filter-and-sort-of-in-memory-data)). Or use `content-visibility: auto` instead of virtualization: the content stays in the DOM, so it *"can be searched for on the page"* ([web.dev](https://web.dev/articles/content-visibility)) |
| Keyboard focus is lost when the focused row scrolls out and unmounts | Its element is removed | Keep the "active row id" in state and restore focus when it re-mounts. This is general practice, not verified against a spec here **(unverified)** |

`hidden="until-found"` is a related platform tool. It keeps collapsed content findable by find-in-page: the browser fires `beforematch`, removes `hidden` and scrolls to the element ([MDN hidden](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/hidden)). It works only for content that **is** in the DOM, so it does not help a virtualized list.

---

## 3. Libraries

### 3.1 TanStack Virtual v3

**What it is.** *"TanStack Virtual is a headless UI utility for virtualizing long lists of elements in JS/TS, React, Vue, Svelte, Solid, Lit, and Angular. It is not a component therefore does not ship with or render any markup or styles for you."* ([introduction](https://tanstack.com/virtual/latest/docs/introduction)). You own the markup. It gives you the numbers: which indexes to render, where, and the total size.

**API (React adapter, 3.14.34)**

| API | Meaning (from the docs) |
|---|---|
| `useVirtualizer({ count, getScrollElement, estimateSize, … })` | A virtualizer for an element that scrolls. `count` = *"The total number of items to virtualize."* |
| `getVirtualItems()` | The items to render: `{ key, index, start, end, size, lane }` |
| `getTotalSize()` | The spacer size. It *"will incrementally change if you choose to dynamically measure your elements"* |
| `estimateSize(index)`, `measureElement` | Size before measuring (estimate high); the measuring ref callback, which needs `data-index` |
| `overscan` | Extra items each side; default `1` |
| `getItemKey(index)` | The React key and the measurement-cache key; default = index |
| `horizontal`, `lanes`, `gap`, `paddingStart/End`, `scrollMargin` | Orientation, masonry columns, spacing, offsets |
| `rangeExtractor` | Choose extra indexes to render (sticky rows) |
| `isRtl` | *"Whether to invert horizontal scrolling to support right-to-left language locales."* This matters for column virtualization in an Arabic UI |
| `anchorTo`, `followOnAppend`; `scrollToIndex`… + `onSettled`; `takeSnapshot()` | End-anchored lists; programmatic scrolling; scroll restoration ([§2.4](#24-scroll-anchoring-prepends-and-restoring-the-position)) |
| `useFlushSync` (React) | Default `true`. The docs suggest `false` if React 19 warns *"flushSync was called from inside a lifecycle method"* or for low-end devices |
| `directDomUpdates` (React) | *"Skip React re-renders for scroll-only updates."* An advanced option; profile first |
| `isScrolling`, `isScrollingResetDelay` | `isScrolling` resets 150 ms after the last scroll event by default. Use it to render cheap placeholders during fast scrolls |

**Example: a dynamic-height list**

```tsx
// Tested: tsc 5.9.3 --noEmit --strict against @tanstack/react-virtual 3.14.34, @types/react 18.3.32 (type-check only)
import { memo, useCallback, useRef } from 'react';
import { useVirtualizer, type VirtualItem } from '@tanstack/react-virtual';

export interface Note { id: string; author: string; body: string } // body length varies -> variable row height

// An element-scrolling list with measured (dynamic) row heights
export function NotesList({ notes }: { notes: readonly Note[] }) {
  const parentRef = useRef<HTMLDivElement>(null);
  const getItemKey = useCallback((i: number) => notes[i]!.id, [notes]); // stable keys, memoized (docs advise this)
  const virtualizer = useVirtualizer({
    count: notes.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 96, // docs: when measuring, estimate the largest likely size
    getItemKey,
    overscan: 6,
  });
  const items = virtualizer.getVirtualItems();
  return (
    <div ref={parentRef} style={{ height: 600, overflow: 'auto', contain: 'strict' }}>
      {/* the spacer: full height so the scrollbar is right */}
      <div style={{ height: virtualizer.getTotalSize(), width: '100%', position: 'relative' }}>
        {/* "block translation": move one wrapper by the first item's start; rows flow normally inside */}
        <div style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${items[0]?.start ?? 0}px)` }}>
          {items.map((item) => (
            <NoteRow key={item.key} item={item} note={notes[item.index]!} measureRef={virtualizer.measureElement} />
          ))}
        </div>
      </div>
    </div>
  );
}

const NoteRow = memo(function NoteRow({
  item, note, measureRef,
}: { item: VirtualItem; note: Note; measureRef: (el: HTMLElement | null) => void }) {
  return (
    <article data-index={item.index} ref={measureRef} style={{ padding: '8px 12px', borderBottom: '1px solid #ddd' }}>
      <strong>{note.author}</strong>
      <p style={{ margin: 0 }}>{note.body}</p>
    </article>
  );
});
```

**Window scrolling.** When the page itself scrolls, use `useWindowVirtualizer` and set `scrollMargin` to the list's distance from the top of the document, then position rows at `item.start - virtualizer.options.scrollMargin` (the pattern in the `scrollMargin` docs). Measure that distance after mount and keep it in *state*, not only in a ref. A ref change does not re-render, so the virtualizer would keep the old margin until something else renders (recommendation).

`contain: 'strict'` on the scroller is a recommendation, not something from the TanStack docs: it tells the browser that layout inside the box does not affect the outside ([§6.3](#63-content-visibility-and-contain-intrinsic-size)).

**When to choose it.** You need full control of the markup (a design system, a `<table>`, RTL), you already use TanStack Table or Query, or you need tables, grids, masonry and lists from one primitive. **When not to.** You want a drop-in component with measurement, sticky groups and "load more" built in: React Virtuoso does more for you.

### 3.2 React Virtuoso

**What it is.** A component library (not headless). The site describes it as *"The most complete React virtualization library for lists, grids, tables, and chat interfaces."* It lists `react-virtuoso` as *"MIT Licensed"* and a separate **Message List** component under a *"Commercial License"*. A newer MIT **Data Table** is described as *"The successor to `TableVirtuoso`"* ([virtuoso.dev](https://virtuoso.dev/)).

**Components** ([overview](https://virtuoso.dev/react-virtuoso/)): `Virtuoso` (flat lists), `GroupedVirtuoso` (groups with sticky headers), `VirtuosoGrid` (*"Same-sized items in a responsive grid layout"*), `TableVirtuoso` (*"Tables with virtualized rows"*), and `GroupedTableVirtuoso`.

**Props that matter for large data** ([Virtuoso API](https://virtuoso.dev/react-virtuoso/api-reference/virtuoso/)):

| Prop | Docs |
|---|---|
| `data` / `totalCount` | *"If data is set, the total count will be inferred from the length of the array."* |
| `computeItemKey` | *"If specified, the component will use the function to generate the `key` property for each list item."* Use the record id |
| `endReached(index)` / `startReached` | *"Gets called when the user scrolls to the end of the list."* |
| `increaseViewportBy` / `overscan` | Render beyond the viewport (in pixels) |
| `fixedItemHeight` / `defaultItemHeight`; `firstItemIndex`; `followOutput`; `useWindowScroll` | Skip or seed measurement; prepending; stick to the bottom (chat); page scrolling |
| `components={{ Footer, EmptyPlaceholder, ScrollSeekPlaceholder }}` + `context` | Footer, empty state, cheap placeholders while scrolling fast |

The example is in [§3.6](#36-example-react-virtuoso). `endReached` is just a callback. It needs the same guards as an `IntersectionObserver` callback ([02 §13](./02-PAGINATION-AND-INFINITE-SCROLLING.md#13-infinite-scrolling)): has a next page, is not already fetching, and the last attempt did not fail.

### 3.3 react-window v2

**What changed.** Version 2.0.0 (August 2025) replaced the v1 components with:

- **`List`**: required `rowComponent`, `rowCount`, `rowHeight`, `rowProps`. `rowHeight` accepts a number, a percentage string, a function of the index, or *"dynamic row height cache returned by the `useDynamicRowHeight` hook"*. The row component *"will receive an `index` and `style` prop by default. Additionally it will receive prop values passed to `rowProps`."*
- **`Grid`**: `cellComponent`, `cellProps`, `columnCount`, `columnWidth`, `rowCount`, `rowHeight`. Sizes must be known ahead of time.
- Optional: `overscanCount`, `rowKey` (*"It is important to always `useCallback` for this prop; do not use an inline function."*), `listRef`/`gridRef` with `scrollToRow`, `onRowsRendered`, `scrollElement` (`"window"` or an ancestor), and a `dir` prop on `Grid`.
- Hooks: `useDynamicRowHeight`, `useIsScrolling`, `useListRef`, `useGridRef`, and a headless `useVirtualizer`.

Source: [react-window README / API](https://github.com/bvaughn/react-window), checked against the 2.5.5 type definitions. Peer dependencies: React 18 or 19.

**Infinite loading.** `react-window-infinite-loader` 2.0.2 still exists, and *"The recommended way to use this library is the new `useInfiniteLoader` hook"*. It takes `isRowLoaded`, `loadMoreRows` (returns a Promise), `rowCount`, `minimumBatchSize` (default 10) and `threshold` (default 15), and returns `onRowsRendered` for `List` ([react-window-infinite-loader](https://github.com/bvaughn/react-window-infinite-loader)). This is an index-range loader, so it fits **virtual pagination** (sparse data by index, [02 §15](./02-PAGINATION-AND-INFINITE-SCROLLING.md#15-virtual-pagination)) better than a cursor chain.

**Usage notes.** The row component must spread `ariaAttributes` onto its root element ([§2.8](#28-accessibility-and-find-in-page)). `rowProps` is compared by value: *"List will automatically re-render rows when values in this object change"*, so memoize the object if the parent re-renders often. A `List` with `rowHeight={36}`, a sparse `orders` array in `rowProps`, and `onRowsRendered` from `useInfiniteLoader({ isRowLoaded, loadMoreRows, rowCount, minimumBatchSize: 100, threshold: 30 })` was type-checked against 2.5.5 while writing this document. It is not reproduced here.

**When to choose it.** Simple, fixed-size lists and grids with a small API. **When not to.** Grids with unknown cell sizes, or when you want sticky groups and an empty state built in.

### 3.4 AG Grid

**What it is.** A full data-grid component (not headless) with its own DOM and rendering. **License:** *"AG Grid Community is available under the MIT licence and AG Grid Enterprise requires a commercial, EULA licence."* Without a key, Enterprise *"will display a watermark and an error message in the console"* ([licensing](https://www.ag-grid.com/react-data-grid/licensing/)).

**Row models** ([row models](https://www.ag-grid.com/react-data-grid/row-models/), version 37.0.0):

| Row model | Edition | Docs |
|---|---|---|
| Client-Side | Community | *"This is the default. The grid will load all of the data into the grid in one go."* Filtering, sorting, grouping and aggregation run in browser memory |
| Infinite | Community | *"This will present the data to the user and load more data as the user scrolls down. Use this if you want to display a large, flat (not grouped) list of data."* |
| Server-Side | Enterprise | *"The Server-Side Row Model builds on the Infinite Row Model."* It adds lazy loading of groups with server-side grouping and aggregation |
| Viewport | Enterprise | *"The grid will inform the server exactly what data it is displaying (first and last row) and the server will provide data for exactly those rows only."* |

**Infinite row model mechanics** ([infinite scrolling](https://www.ag-grid.com/react-data-grid/infinite-scrolling/)): `getRows({ startRow, endRow, sortModel, filterModel, successCallback, failCallback })`, so blocks are requested **by row offset** (virtual pagination over offset, with offset's drift, [02 §11](./02-PAGINATION-AND-INFINITE-SCROLLING.md#11-consistency-under-concurrent-inserts-deletes-and-updates)). `cacheBlockSize` defaults to 100. For `maxBlocksInCache` the docs say *"Default is no limit, so every requested block is kept"*; with a limit, *"blocks that were least recently viewed will be purged"*. `maxConcurrentDatasourceRequests` defaults to 2. If the last row is unknown, pass `-1` (or leave it blank).

**Using it from React (recommendation, type-checked against 37.0.0 while writing this document, not reproduced):** register `InfiniteRowModelModule` through the `modules` prop, set `rowModelType="infinite"`, and create the `datasource` once (for example `useRef(...).current`). In `getRows`, call `successCallback(rows, lastRow)` with the total if you know it, with `startRow + rows.length` when a short block proves the end, and with `-1` otherwise. Call `failCallback()` on error so the grid does not wait forever. Set `getRowId` to the record id, and set `maxBlocksInCache` to cap memory, because the default keeps every block.

**DOM virtualisation:** a 10-row buffer each side, and columns within 200 px each side. It can be turned off with `suppressRowVirtualisation` / `suppressColumnVirtualisation` ([DOM virtualisation](https://www.ag-grid.com/react-data-grid/dom-virtualisation/)).

**When to choose it.** Spreadsheet-like back-office grids where you want editing, grouping, pivoting, Excel export, column menus and accessibility done for you, and the bundle size and (for Enterprise) the license are acceptable. **When not to.** A design-system-driven UI with custom row markup, or when a list is enough.

### 3.5 TanStack Table v9 and v8

**What it is.** A headless table *state and row-model engine*. It builds rows, columns, headers and cells, and it runs sorting, filtering, grouping and pagination in memory, or lets the server do them (`manual*`). It renders nothing and does not virtualize: *"Virtualization is a rendering strategy, not a table feature."* ([virtualization guide](https://tanstack.com/table/latest/docs/framework/react/guide/virtualization)).

**v9 is the current major (9.3.1).** The React migration guide: *"The number one change: `useReactTable` is now `useTable`"*, and features and row models are declared up front with `tableFeatures({ … })`. `stockFeatures` gives v8-like "everything included". A deprecated `useLegacyTable` in `@tanstack/react-table/legacy` accepts the v8-style API as a temporary bridge ([migrating to v9](https://tanstack.com/table/latest/docs/framework/react/guide/migrating)).

| | v8 (8.21.3) | v9 (9.3.1) |
|---|---|---|
| Hook | `useReactTable(options)` | `useTable(options, selector?)` |
| Core row model | `getCoreRowModel: getCoreRowModel()` (required) | Automatic |
| Features | All built in | Registered: `tableFeatures({ rowSortingFeature, … })`. APIs exist only for registered features. **Tested here:** `getVisibleLeafColumns()` and `row.getVisibleCells()` do not type-check without `columnVisibilityFeature` |
| Client row models | `getSortedRowModel()` etc. as options | `sortedRowModel: createSortedRowModel()` inside `tableFeatures` |
| Column helper | `createColumnHelper<Row>()` | `createColumnHelper<typeof features, Row>()` + `columnHelper.columns([...])` |
| Rendering cells | `flexRender(def, ctx)` | `flexRender(def, ctx)` or `<FlexRender cell={…} />` / `<table.FlexRender …/>` |
| React Compiler | Not compatible (the v9 docs call v9 *"the first version of TanStack Table that is compatible with the React Compiler"*) | Compatible ([React Compiler guide](https://tanstack.com/table/latest/docs/framework/react/guide/react-compiler)) |
| Module format | ESM + CJS | *"ESM-only: UMD and CJS builds have been dropped."* |

**React 18 note (tested).** With `@types/react` 18.3.32, `<FlexRender cell={cell} />` fails with TypeScript error TS2786 ('FlexRender' cannot be used as a JSX component). Its declared return type includes `bigint` and `Promise`, which React 18's `ReactNode` type does not accept. The same file type-checks with `@types/react` 19.3.3. On React 18, call `flexRender(cell.column.columnDef.cell, cell.getContext())`, as the examples below do. Whether `FlexRender` *runs* correctly on React 18 was not tested (no browser run).

**Server-driven data (`manual*`).** From the [client-side vs server-side guide](https://tanstack.com/table/latest/docs/guide/client-side-vs-server-side):

- *"A `manual*` option does not fetch or transform data. It tells the table to use the data you provide as already processed for that feature."* The options are `manualPagination`, `manualSorting`, `manualFiltering`, `manualGrouping`, `manualExpanding` and `manualAggregation`.
- Do not mix scopes by accident: *"client-side sorting after server-side pagination sorts the current page, not every matching row."*
- For manual pagination, give `rowCount` or `pageCount`. Use `pageCount: -1` when the total is unknown (cursor APIs). Then `getCanNextPage()` cannot detect the end, so drive "Next" from your API's `has_next_page`.
- *"`manualPagination` disables `autoResetPageIndex` by default."* In a fully manual setup, reset the page index yourself in `onSortingChange` / `onGlobalFilterChange`.
- Use `getRowId` with a stable backend id *"when selection, expansion, or other row state must survive requests"*.

**How big can client-side be?** The guide says *"tables with just a few thousand rows are often practical in the browser"*, that the maintainers stress-test features with 1 million client-side rows, and that v9 "can claim" up to 15 million. These are the vendor's own claims, not verified here. The guide also lists what to measure: payload size, browser memory and row-model time. An **experimental** worker plugin moves filter, group and sort into a Web Worker. Its docs say not to reach for it *"unless you are processing **100,000+ rows on the client**"* ([worker row models](https://tanstack.com/table/latest/docs/guide/worker-row-models)).

**Column visibility** is a feature in v9 (`columnVisibilityFeature`) with a `columnVisibility` state map. A column is hidden only if its id maps to `false` ([column visibility](https://tanstack.com/table/latest/docs/framework/react/guide/column-visibility)). Virtualize columns over `table.getVisibleLeafColumns()`, so hidden columns are never counted.

**Row + column virtualization (2-D).** The guide's pattern: rows absolutely positioned by the row virtualizer, columns windowed by a horizontal virtualizer with **left and right spacer cells**: *"Those spacer cells preserve the horizontal scroll width while the renderer only mounts the virtual columns."* If both virtualizers *measure* the same cell, give each its own `indexAttribute` (`data-row-index`, `data-column-index`) ([Virtualizer API](https://tanstack.com/virtual/latest/docs/api/virtualizer)).

A type-checked version of this pattern (v9, `columnSizingFeature` + `columnVisibilityFeature`) was written for this document (`ColumnVirtualGrid.tsx`, [Appendix A](#appendix-a-test-files-and-what-they-showed)). It is not reproduced here, because it is the official `virtualized-columns` example plus three changes worth copying:

1. **RTL:** pass `isRtl: document.dir === 'rtl'` (or your locale flag) to the *column* virtualizer. The option *"invert[s] horizontal scrolling to support right-to-left language locales"*, which matters for SATURN's Arabic UI. RTL behaviour was not tested in a browser.
2. **Accessibility:** set `aria-colcount` on the table to the visible leaf-column count, `aria-colindex` on each rendered cell, and `aria-hidden` on the spacer cells.
3. **Header mapping:** mapping `headerGroup.headers[virtualColumn.index]` works only with a single header row. With grouped headers, header cells do not line up 1:1 with leaf columns, and you need a per-group mapping.

### 3.6 Example: React Virtuoso

```tsx
// Tested: tsc 5.9.3 --noEmit --strict against react-virtuoso 4.18.26, @tanstack/react-query 5.108.7 (type-check only)
import { useCallback, useMemo } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Virtuoso } from 'react-virtuoso';

export interface Order { id: string; number: string; customer_name: string; total_cents: number }
interface Page { data: Order[]; next_cursor: string | null }
declare function fetchOrdersPage(cursor: string | null, signal: AbortSignal): Promise<Page>;

// ---- React Virtuoso: variable heights measured for you; endReached drives loading -------------
export function OrdersVirtuoso() {
  const q = useInfiniteQuery({
    queryKey: ['orders', 'virtuoso'],
    queryFn: ({ pageParam, signal }) => fetchOrdersPage(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (p) => p.next_cursor,
  });
  const orders = useMemo(() => q.data?.pages.flatMap((p) => p.data) ?? [], [q.data]);
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = q;

  // endReached fires when the user scrolls to the end; guard it exactly like a sentinel callback
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetching && !isFetchNextPageError) void fetchNextPage();
  }, [hasNextPage, isFetching, isFetchNextPageError, fetchNextPage]);

  if (q.status === 'pending') return <p>Loading…</p>;
  if (!q.data) return <p role="alert">{q.error?.message}</p>;
  return (
    <Virtuoso
      style={{ height: 600 }}
      data={orders}
      computeItemKey={(_, o) => o.id}
      increaseViewportBy={{ top: 0, bottom: 400 }} // render (and so reach the end) 400px early
      endReached={loadMore}
      itemContent={(_, o) => <div style={{ padding: 8 }}>#{o.number} · {o.customer_name}</div>}
      context={{ hasNextPage, isFetchNextPageError, retry: () => void fetchNextPage() }}
      components={{ Footer: OrdersFooter, EmptyPlaceholder: NoOrders }} // module-level components: stable identity
    />
  );
}

type FooterContext = { hasNextPage: boolean; isFetchNextPageError: boolean; retry: () => void };
function OrdersFooter({ context }: { context: FooterContext }) {
  if (context.isFetchNextPageError) return <button type="button" onClick={context.retry}>Retry</button>;
  return <p>{context.hasNextPage ? 'Loading more…' : 'End of list'}</p>;
}
function NoOrders() {
  return <p>No orders.</p>;
}
```

Note: the footer and empty components are module-level and receive state through `context`. A component defined inline in `components={{…}}` is a new component type on every render. React would then remount it, which is the general React rule ([§5.4](#54-component-splitting-state-colocation-and-keys)). Whether Virtuoso adds its own handling for this was not checked.

### 3.7 Comparison

| | TanStack Virtual | React Virtuoso | react-window v2 | AG Grid | TanStack Table |
|---|---|---|---|---|---|
| **What it is** | Virtualization engine (hook) | Virtualized list, table and grid components | Virtualized `List` / `Grid` components + hooks | Complete data-grid component | Table state + row models (no rendering, no virtualization) |
| **Headless** | Yes | No (you supply item content) | Mostly no (`useVirtualizer` hook is headless) | No | Yes |
| **Dynamic heights** | Yes: `measureElement` + `estimateSize` | Yes, automatic (ResizeObserver) | `List`: yes, via `useDynamicRowHeight`. `Grid`: no, sizes must be known | Yes, auto-height rows (not checked in detail here) | n/a (pair it with a virtualizer) |
| **Tables** | You build them (official Table examples) | `TableVirtuoso`; MIT Data Table as its successor | Build them with `Grid` or the `useVirtualizer` hook | Built in | Built for tables; combine with Virtual |
| **Infinite loading** | Your code (range → `fetchNextPage`, [§4](#4-integrated-example-a-100k-row-server-paged-table)) | `endReached` / `startReached` | `react-window-infinite-loader` (`useInfiniteLoader`) | Infinite row model (Community); Server-Side (Enterprise) | Your code (`manual*` + Query) |
| **Window scrolling** | `useWindowVirtualizer` | `useWindowScroll` | `scrollElement="window"` | Has its own scroll | n/a |
| **License** | MIT (unverified for this release; check the repo) | `react-virtuoso`: MIT; Message List: commercial | MIT (unverified for this release; check the repo) | Community: MIT; Enterprise: commercial EULA | MIT (unverified for this release; check the repo) |
| **Bundle notes (sourced only)** | — | — | — | — | v9: *"Start with 5kb of bundled JS and only bundle the features you need"* (vendor claim) |

Recommendation for a React + TanStack Query stack such as SATURN's: **TanStack Table + TanStack Virtual** for data tables (one mental model, headless, so it fits a bilingual RTL design system). **React Virtuoso** for feeds, chat-like timelines and grouped lists where its built-in measurement and footers save code. **AG Grid** only when spreadsheet features are a requirement.

---

## 4. Integrated example: a 100k-row server-paged table

**Goal.** An orders table over about 100,000 rows that the server sorts and pages with a cursor ([02 §8](./02-PAGINATION-AND-INFINITE-SCROLLING.md#8-cursor-pagination-the-api-contract)). Pages of 100 rows load as the user scrolls, with no sentinel element. The virtualizer's rendered range decides when to fetch. Rows can wrap, so they are measured. Sorting is server-side. The fetch logic (`useInfiniteQuery`, cursors, `isFetchNextPageError`) is explained in [02 §13](./02-PAGINATION-AND-INFINITE-SCROLLING.md#13-infinite-scrolling). This section is about rendering it correctly.

The flow: the user scrolls → the virtualizer's range changes → an effect sees the new last rendered index → a pure check decides → `fetchNextPage()` → the page arrives, so `count` and the spacer grow. If the page fails, auto-loading stops and a Retry button appears in a status row at the end of the list.

The decision is a pure function, so it can be tested on its own:

```ts
// Tested: node 24.19.0 (node/test-should-fetch-more.ts) and tsc --noEmit
// The fetch-more decision for a virtualized infinite list, as a pure function.

export interface FetchMoreInput {
  lastRenderedIndex: number; // index of the last item the virtualizer rendered (-1 if none)
  loadedCount: number; // rows loaded so far
  prefetchRows: number; // start loading when within this many rows of the end
  hasNextPage: boolean;
  isFetching: boolean; // any fetch for this query: next page OR a background refetch
  isFetchNextPageError: boolean; // the last next-page fetch failed
  isPlaceholderData: boolean; // rows on screen belong to the previous query key
}

export function shouldFetchMore(s: FetchMoreInput): boolean {
  if (s.lastRenderedIndex < 0) return false;
  if (s.lastRenderedIndex < s.loadedCount - s.prefetchRows) return false;
  if (!s.hasNextPage) return false;
  if (s.isFetching) return false;
  if (s.isFetchNextPageError) return false;
  if (s.isPlaceholderData) return false;
  return true;
}
```

Its test simulates 50 re-renders while the server keeps failing. **With** the error guard: 1 attempt, then the list waits for the user. **Without** it: 50 attempts, one per render. That is the retry-forever bug that reviewers found in an earlier document of this series, and it is present in the official examples (finding 4 above).

The component (TanStack Table **v9**):

```tsx
// Tested: tsc 5.9.3 --noEmit --strict against @tanstack/react-table 9.3.1, @tanstack/react-virtual 3.14.34,
// @tanstack/react-query 5.108.7, @types/react 18.3.32 (type-check only; not rendered in a browser)
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { keepPreviousData, useInfiniteQuery, type QueryFunctionContext } from '@tanstack/react-query';
import {
  columnSizingFeature,
  columnVisibilityFeature,
  createColumnHelper,
  flexRender,
  rowSortingFeature,
  tableFeatures,
  useTable,
  type ColumnVisibilityState,
  type SortingState,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { shouldFetchMore } from './should-fetch-more';

// ---- API contract (cursor/keyset, see doc 02 §8) -------------------------------------------
export interface Order {
  id: string; number: string; created_at: string; customer_name: string; city: string; status: string; total_cents: number;
}
interface OrdersPage {
  data: Order[];
  page_info: { has_next_page: boolean; next_cursor: string | null };
  total_estimate: number | null; // planner estimate or capped count (doc 02 §12); null = unknown
}
type SortParam = 'created_at:desc' | 'created_at:asc' | 'total_cents:desc' | 'total_cents:asc';
type OrdersKey = readonly ['orders', 'virtual-table', { sort: SortParam; status: string | null }];

const PAGE_SIZE = 100;
const ROW_ESTIMATE_PX = 41; // estimate a little high: the docs advise estimating the largest likely size
const PREFETCH_ROWS = 60; // start the next page when the last rendered row is this close to the end

function toSortParam(sorting: SortingState): SortParam {
  const s = sorting[0];
  if (s?.id === 'total_cents') return s.desc ? 'total_cents:desc' : 'total_cents:asc';
  if (s?.id === 'created_at') return s.desc ? 'created_at:desc' : 'created_at:asc';
  return 'created_at:desc';
}

async function fetchOrdersPage({ queryKey, pageParam, signal }: QueryFunctionContext<OrdersKey, string | null>): Promise<OrdersPage> {
  const [, , { sort, status }] = queryKey;
  const url = new URL('/v1/orders', window.location.origin);
  url.searchParams.set('limit', String(PAGE_SIZE));
  url.searchParams.set('sort', sort);
  if (status) url.searchParams.set('status', status);
  if (pageParam) url.searchParams.set('cursor', pageParam);
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`GET /v1/orders failed: ${res.status}`);
  return (await res.json()) as OrdersPage;
}

// ---- Table definition: module level, so `features` and `columns` are stable references ---------
// No sortedRowModel is registered: the server sorts (manualSorting below).
const features = tableFeatures({ rowSortingFeature, columnSizingFeature, columnVisibilityFeature });
const col = createColumnHelper<typeof features, Order>();
const money = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'EGP' });
const columns = col.columns([
  col.accessor('number', { header: 'Order', size: 110, enableSorting: false }),
  col.accessor('created_at', { header: 'Placed', size: 180, cell: (info) => new Date(info.getValue()).toLocaleString() }),
  col.accessor('customer_name', { header: 'Customer', size: 260, enableSorting: false }), // may wrap -> variable height
  col.accessor('city', { header: 'City', size: 140, enableSorting: false }),
  col.accessor('status', { header: 'Status', size: 120, enableSorting: false }),
  col.accessor('total_cents', { header: 'Total', size: 130, cell: (info) => money.format(info.getValue() / 100) }),
]);

// Firefox measures table-row borders differently (TanStack Table docs). Skip measuring there by
// NOT attaching the measuring ref; passing `measureElement: undefined` would not disable it.
const MEASURE_ROWS = typeof navigator !== 'undefined' && !navigator.userAgent.includes('Firefox');

export function OrdersVirtualTable({ status = null }: { status?: string | null }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [sorting, setSorting] = useState<SortingState>([{ id: 'created_at', desc: true }]);
  const [columnVisibility, setColumnVisibility] = useState<ColumnVisibilityState>({});
  const sort = toSortParam(sorting);

  const {
    data, error, refetch, status: queryStatus, fetchNextPage,
    hasNextPage, isFetching, isFetchingNextPage, isFetchNextPageError, isPlaceholderData,
  } = useInfiniteQuery({
    queryKey: ['orders', 'virtual-table', { sort, status }] as const, // every server-owned input is in the key
    queryFn: fetchOrdersPage,
    initialPageParam: null as string | null,
    // An empty page that claims "more" would make the list fetch forever; treat it as the end.
    getNextPageParam: (last) => (last.data.length > 0 && last.page_info.has_next_page ? last.page_info.next_cursor : null),
    placeholderData: keepPreviousData, // show the old list (dimmed) while a new sort/filter loads
    // No maxPages: dropping pages from the front would shift every row index under the virtualizer.
  });

  // A different filter is a different list: start it at the top (sorting does this in its handler).
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [status]);

  const flatData = useMemo(() => data?.pages.flatMap((p) => p.data) ?? [], [data]);
  const totalEstimate = data?.pages[0]?.total_estimate ?? null;

  const table = useTable(
    {
      features,
      columns,
      data: flatData,
      getRowId: (o) => o.id, // stable ids: selection/measurement survive refetches and re-sorts
      state: { sorting, columnVisibility },
      onSortingChange: (updater) => {
        setSorting(updater);
        scrollRef.current?.scrollTo({ top: 0 }); // a new sort is a new list: start at the top
      },
      onColumnVisibilityChange: setColumnVisibility,
      manualSorting: true, // the server already sorted `data`
      enableMultiSort: false,
    },
    (state) => state,
  );
  const rows = table.getRowModel().rows;

  // One extra "status row" after the data while more pages exist (or the last fetch failed).
  const hasStatusRow = hasNextPage || isFetchNextPageError;
  // Keyed on flatData (memoized above), not on the rows array: a getItemKey that changes identity makes the
  // virtualizer rebuild its measurements. With manualSorting, row order equals flatData order.
  const getItemKey = useCallback((index: number) => flatData[index]?.id ?? 'status-row', [flatData]);

  const virtualizer = useVirtualizer({
    count: rows.length + (hasStatusRow ? 1 : 0),
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_ESTIMATE_PX,
    getItemKey,
    overscan: 8,
  });
  const virtualItems = virtualizer.getVirtualItems();
  const lastRenderedIndex = virtualItems.length > 0 ? virtualItems[virtualItems.length - 1]!.index : -1;

  // Fetch more from the virtualizer's range (no sentinel element). Depends on primitives only, so it
  // runs when the range or the fetch state changes, not on every render.
  useEffect(() => {
    const go = shouldFetchMore({
      lastRenderedIndex, loadedCount: rows.length, prefetchRows: PREFETCH_ROWS,
      hasNextPage, isFetching, isFetchNextPageError, isPlaceholderData, // guards: see should-fetch-more.ts
    });
    if (go) void fetchNextPage();
  }, [lastRenderedIndex, rows.length, hasNextPage, isFetching, isFetchNextPageError, isPlaceholderData, fetchNextPage]);

  // ---- states --------------------------------------------------------------------------------
  if (queryStatus === 'pending') return <TableSkeleton rows={12} />;
  // A failed NEXT page also sets status 'error' but keeps data; only show a full error with no data.
  if (!data) {
    return (
      <p role="alert">
        Could not load orders: {error?.message ?? 'unknown error'} <button type="button" onClick={() => void refetch()}>Retry</button>
      </p>
    );
  }
  if (rows.length === 0 && !isPlaceholderData) return <p>No orders match these filters.</p>;

  const headerGroups = table.getHeaderGroups();
  return (
    <div>
      <p aria-live="polite">
        {rows.length.toLocaleString()} loaded
        {totalEstimate !== null ? ` of about ${totalEstimate.toLocaleString()}` : ''}
        {isFetchingNextPage ? ' · loading more…' : ''}
      </p>
      <div
        ref={scrollRef}
        style={{ height: 640, overflow: 'auto', position: 'relative', opacity: isPlaceholderData ? 0.6 : 1 }}
        aria-busy={isFetching}
      >
        {/* role="table": the CSS display change may drop native table semantics in some browsers (unverified).
            aria-rowcount must be exact or -1 (unknown): an estimate is not exact, so use -1 until the end. */}
        <table role="table" aria-rowcount={hasNextPage ? -1 : rows.length + 1} style={{ display: 'grid' }}>
          <thead style={{ display: 'grid', position: 'sticky', top: 0, zIndex: 1, background: 'white' }}>
            {headerGroups.map((hg) => (
              <tr key={hg.id} aria-rowindex={1} style={{ display: 'flex', width: '100%' }}>
                {hg.headers.map((header) => {
                  const sorted = header.column.getIsSorted();
                  return (
                    <th
                      key={header.id}
                      style={{ display: 'flex', width: header.getSize() }}
                      aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}
                    >
                      {header.column.getCanSort() ? (
                        <button type="button" onClick={header.column.getToggleSortingHandler()}>
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          {sorted === 'asc' ? ' ▲' : sorted === 'desc' ? ' ▼' : ''}
                        </button>
                      ) : (
                        flexRender(header.column.columnDef.header, header.getContext())
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody style={{ display: 'grid', position: 'relative', height: virtualizer.getTotalSize() }}>
            {virtualItems.map((vItem) => {
              const row = rows[vItem.index];
              if (!row) {
                // the status row after the last loaded row
                return (
                  <tr key={vItem.key} data-index={vItem.index} style={rowStyle(vItem.start)}>
                    <td style={{ display: 'flex', width: '100%' }}>
                      {isFetchNextPageError ? (
                        <span role="alert">
                          Could not load more orders.{' '}
                          <button type="button" onClick={() => void fetchNextPage()} disabled={isFetching}>Retry</button>
                        </span>
                      ) : 'Loading more…'}
                    </td>
                  </tr>
                );
              }
              return (
                <tr
                  key={vItem.key}
                  data-index={vItem.index} // the virtualizer maps a measured element back to its index
                  ref={MEASURE_ROWS ? virtualizer.measureElement : undefined}
                  aria-rowindex={vItem.index + 2 /* 1-based, after the header row */}
                  style={rowStyle(vItem.start)}
                >
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} style={{ display: 'flex', width: cell.column.getSize() }}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!hasNextPage && !isFetchNextPageError && <p>End of list.</p>}
    </div>
  );
}

const rowStyle = (start: number): CSSProperties =>
  ({ display: 'flex', position: 'absolute', width: '100%', transform: `translateY(${start}px)` });

function TableSkeleton({ rows }: { rows: number }) {
  const bar: CSSProperties = { height: ROW_ESTIMATE_PX - 4, margin: '2px 0', background: '#eee' };
  return <div aria-busy="true" aria-label="Loading orders">{Array.from({ length: rows }, (_, i) => <div key={i} style={bar} />)}</div>;
}
```

**The same component on TanStack Table v8 (8.21.3)** differs only in the table setup. A v8 copy was type-checked as its own file. The changes:

- import `useReactTable` and `getCoreRowModel` instead of `useTable` and the feature objects; the visibility state type is `VisibilityState` instead of `ColumnVisibilityState`;
- no `features` constant: `createColumnHelper<Order>()` and a plain `columns` array instead of `col.columns([...])`;
- pass `getCoreRowModel: getCoreRowModel()` in the options, and drop `features` and the second (selector) argument;
- everything else (the query, the virtualizer, `flexRender`, the markup) is identical.

**Why each decision (read these before copying):**

- **Fetch-more from the range, not a sentinel.** `lastRenderedIndex` comes from `getVirtualItems()`. The effect depends on primitives (`lastRenderedIndex`, `rows.length`, flags), so it runs when the range or the fetch state changes. The official TanStack Virtual example puts `rowVirtualizer.getVirtualItems()` (a new array each render) in the dependency list, which re-runs the effect on every render.
- **The guards:** `isFetching`, not only `isFetchingNextPage`. A background refetch of all pages is also a fetch, and `fetchNextPage()` cancels it by default (`cancelRefetch: true`, [02 §13](./02-PAGINATION-AND-INFINITE-SCROLLING.md#13-infinite-scrolling)). `isFetchNextPageError` stops the loop after a failure (tested). `isPlaceholderData`: while a new sort loads, the rows on screen belong to the *old* key, so near-the-end must not trigger a fetch for the new key.
- **The status row.** `count = rows.length + 1` while more pages exist or the last one failed. The extra row shows "Loading more…" or an inline **Retry**. `rows[index]` is `undefined` for it. This replaces a sentinel element and keeps the retry button reachable by keyboard.
- **A short first page fills the screen.** If 20 rows fit on screen, `lastRenderedIndex` reaches `rows.length - 1` on the first render, and the effect fetches again. No scrolling is needed (tested case "short first page").
- **No `maxPages`.** Dropping pages from the front shifts every index under the virtualizer and moves the rows on screen. If memory is a concern at 100k rows, use virtual pagination instead ([02 §15](./02-PAGINATION-AND-INFINITE-SCROLLING.md#15-virtual-pagination)). There each page is its own query and is evicted by `gcTime` ([03](./03-CACHING-AND-STATE-MANAGEMENT.md)), so indexes are absolute and nothing shifts.
- **Stable identity.** `features` and `columns` are module-level. `flatData` is memoized on `data`. `getItemKey` uses `flatData`, so its identity changes only when data changes. `getRowId` uses the order id, so measurement and selection follow the record across sorts and refetches.
- **Sorting is server-side** (`manualSorting: true`, no `sortedRowModel` registered). The sort is in the query key, and the scroll goes back to the top in `onSortingChange`. A filter change (`status`) is also a new list, so an effect scrolls to the top.
- **`placeholderData: keepPreviousData`** keeps the old rows (dimmed, `aria-busy`) while the new sort loads, instead of a skeleton flash. If you would rather not show stale rows at all, remove it and show the skeleton. Both are valid UX choices.
- **Errors.** No data → full error with a Retry button (`refetch`). A failed *next* page → the loaded rows stay, and the status row offers Retry. `status === 'error'` alone is not used to replace the list, because a failed next page also sets it while keeping `data` ([02 §13](./02-PAGINATION-AND-INFINITE-SCROLLING.md#13-infinite-scrolling)).
- **An empty page that claims "more"** would make the list fetch forever. `getNextPageParam` treats it as the end.
- **Accessibility.** `aria-rowcount` is `-1` until the end is reached, because an estimate is not an exact count, and MDN says to use `-1` when the total is unknown. `aria-rowindex` is on every row, `aria-sort` is on sortable headers, and the sort control is a real `<button>`. `role="table"` is explicit because the CSS changes the table's display ([§2.5](#25-sticky-headers-and-table-layout)).
- **Unmount.** The query function forwards `signal`, so TanStack Query can abort an in-flight page when it cancels the query ([01 §12.2](./01-DATA-FETCHING-FUNDAMENTALS.md#122-cancellation-with-abortcontroller)). The virtualizer cleans up its own observers.
- **Not covered here:** runtime behaviour in a real browser (scroll feel, measurement jitter, Firefox), and memory at 100k rows. Measure them as in [09](./09-PERFORMANCE-BENCHMARKING.md).

---

## 5. React rendering

### 5.1 What a re-render costs, and when it matters

When state changes, React re-renders that component *and all of its children*, unless something lets it skip them ([React Compiler introduction](https://react.dev/learn/react-compiler/introduction)). For one row this is cheap. For a table of 1,000 rows, each with 8 cells, one keystroke in a filter box can re-render 9,000 components. Find out *what* re-renders before changing code: use the React DevTools Profiler, or `<Profiler onRender>`. The `<Profiler>` component *"is disabled in the production build by default"* ([Profiler](https://react.dev/reference/react/Profiler)). How to profile is covered in [09](./09-PERFORMANCE-BENCHMARKING.md).

React's docs give principles that remove most memoization needs. *"When a component visually wraps other components, let it accept JSX as children"*, *"Prefer local state and don't lift state up any further than necessary"*, and *"Avoid unnecessary Effects that update state. Most performance problems in React apps are caused by chains of updates originating from Effects that cause your components to render over and over."* ([useMemo](https://react.dev/reference/react/useMemo)).

### 5.2 memo, useMemo, useCallback

| Tool | What it does | Helps when | Does nothing (or harms) when |
|---|---|---|---|
| `memo(Component)` | Skips re-rendering if every prop is `Object.is`-equal to last time | The component *"re-renders often with the same exact props, and its re-rendering logic is expensive"* ([memo](https://react.dev/reference/react/memo)) | Props are always new (inline objects, arrays, functions): *"`memo` is completely useless if the props passed to your component are always different"* |
| `useMemo(fn, deps)` | Caches a computed value between renders | The calculation is *"noticeably slow, and its dependencies rarely change"*; or the value is a prop of a `memo` child; or it is an Effect dependency ([useMemo](https://react.dev/reference/react/useMemo)) | Cheap calculations. React's guidance: memoize when the logged time adds up to about `1ms` or more |
| `useCallback(fn, deps)` | Caches a function identity | The function is a prop of a `memo` child or an Effect dependency | The child is not memoized. Then the stable identity changes nothing |

`memo` *"is a performance optimization, not a guarantee"*, and React may still re-render ([memo](https://react.dev/reference/react/memo)). Measure the result with *"CPU Throttling"* on, because *"your machine is probably faster than your users'"* ([useMemo](https://react.dev/reference/react/useMemo)).

### 5.3 The React Compiler

- **Status:** *"React Compiler is now stable and has been tested extensively in production."* It is a build-time Babel plugin (`babel-plugin-react-compiler`, 1.0.0 on npm). It memoizes components and hooks automatically, and *"In most cases, this memoization will be as precise, or moreso, than what you may have written"* ([introduction](https://react.dev/learn/react-compiler/introduction)).
- **React 18 works.** *"React Compiler is designed to work best with React 19, but it also supports React 17 and 18."* Set `target: '18'` and install `react-compiler-runtime` as a runtime dependency (*"Not in `devDependencies`"*) ([target](https://react.dev/reference/react-compiler/target)).
- **Vite:** with `@vitejs/plugin-react` before 6.0.0 (SATURN uses ^4.3.4), add the plugin through `react({ babel: { plugins: ['babel-plugin-react-compiler'] } })`. In 6.0.0 that inline Babel option was removed, and the docs show `@rolldown/plugin-babel` instead ([installation](https://react.dev/learn/react-compiler/installation)). With a `target`, pass it as `['babel-plugin-react-compiler', { target: '18' }]` (illustrative).
- **Limits:** the compiler *"only memoizes React components and hooks, not every function"*, and its memoization *"is not shared across multiple components or hooks"*. It does not make an expensive filter over 100k rows cheap. It only avoids repeating it. `useMemo`/`useCallback` remain *"an escape hatch"*, e.g. to keep an Effect dependency stable.
- **Libraries:** TanStack Table **v8 is not compiler-compatible**. v9 is, and its maintainers' benchmark *"do[es] not show a reason to enable the React Compiler only for a data grid"*: the biggest gain was stopping unrelated parent renders from cascading ([Table React Compiler guide](https://tanstack.com/table/latest/docs/framework/react/guide/react-compiler)). Compatibility of TanStack Virtual and Virtuoso with the compiler was not checked **(unverified)**.

**Recommendation:** adopt the compiler for the whole app, or not at all, after reading its incremental-adoption guide. Do not adopt it as a grid fix. Virtualization and state colocation give larger, more predictable wins for big lists.

### 5.4 Component splitting, state colocation and keys

- **Colocate state.** Keep keystroke state (the draft text of a search box) in the input's own small component, and pass only the submitted value up. Then a keystroke re-renders the box, not the 1,000-row page.
- **Pass children.** A page shell that holds the search state and receives the table as `children` re-renders when the query changes, but `children` were created by *its* parent, so React does not re-render them.
- **Split by update frequency.** A row that ticks (a live "time since order" counter) should be its own small component, so only it re-renders each second.
- **Keys:** use the record's id. Index keys break state when items are inserted, removed or re-sorted, and random keys recreate every component and DOM node on every render ([Rendering lists](https://react.dev/learn/rendering-lists)). In virtual lists the key is also the measurement-cache key ([§2.7](#27-dom-recycling-what-libraries-actually-do)).
- **Do not define components inside components.** Each render makes a new component type, and React remounts it, losing its state and DOM ([Preserving and resetting state](https://react.dev/learn/preserving-and-resetting-state)). The same applies to `lazy()`: *"Do not declare `lazy` components inside other components"* ([lazy](https://react.dev/reference/react/lazy)).

### 5.5 Code splitting: lazy, Suspense and route-level splitting

**`lazy` + dynamic `import()`.** `lazy(() => import('./Heavy'))` returns a component whose code downloads on first render. While it loads, the nearest `<Suspense>` shows its `fallback`. Declare lazy components *"at the top level of your module"*. Good candidates in a data app: charts, rich editors, export dialogs, map views, and heavy grid configurations that only some users open.

**Route-level splitting with React Router 7 (data mode).** The route object's `lazy` loads route properties on demand. Two forms are supported in 7.18.7 (checked in its type definitions). The function form returns all properties at once, as shown on the [route object page](https://reactrouter.com/start/data/route-object). The object form has one loader per property. The object form arrived in v7.5: *"React Router v7.5 introduces a more granular, object-based `route.lazy` API"*, and loaders and actions only wait for their own lazy function ([Remix blog, Faster lazy loading](https://remix.run/blog/faster-lazy-loading)).

```tsx
// Tested: tsc 5.9.3 --noEmit --strict against react-router-dom 7.18.7 (type-check only)
import { createBrowserRouter } from 'react-router-dom';

export const router = createBrowserRouter([
  {
    path: '/orders',
    // Function form: one chunk with everything the route needs
    lazy: async () => {
      const m = await import('./routes/orders');
      return { Component: m.OrdersPage, loader: m.ordersLoader };
    },
  },
  {
    path: '/reports',
    // Object form (per-property): the loader and the component load in parallel, as separate chunks
    lazy: {
      loader: async () => (await import('./routes/reports-loader')).reportsLoader,
      Component: async () => (await import('./routes/reports')).ReportsPage,
    },
  },
]);
```

SATURN's router already lazy-loads every page this way (function form, `apps/web/src/app/router.tsx`). Its comment explains the choice of route `lazy` over `React.lazy`: it avoids a "component suspended while responding to synchronous input" crash. The mapping of SATURN's screens is covered in [08](./08-PRODUCTION-ARCHITECTURE.md).

**Prefetching chunks** before the user clicks (hover, idle) is covered in [01 §5](./01-DATA-FETCHING-FUNDAMENTALS.md#5-preloading-and-prefetching).

### 5.6 Concurrent rendering: transitions and deferred values

React can prepare an update in the background and interrupt it for more urgent input. Two APIs mark work as non-urgent:

| | `useTransition` / `startTransition` | `useDeferredValue` |
|---|---|---|
| You mark | The **state update** (`startTransition(() => setX(...))`) | A **value** (`const d = useDeferredValue(x)`) |
| Use when | You own the `set` call: switching tabs or views, applying a sort | The value comes from props or a hook you do not control, or you want the input urgent and a heavy child lagging |
| Pending signal | `isPending` from `useTransition` (the standalone `startTransition` has none) | Compare `value !== deferredValue` |
| Interruption | *"A state update marked as a Transition will be interrupted by other state updates"* ([useTransition](https://react.dev/reference/react/useTransition)) | *"The background re-render is interruptible"*. It restarts if the value changes again ([useDeferredValue](https://react.dev/reference/react/useDeferredValue)) |
| Delay | None: work starts as soon as possible at lower priority | *"There is no fixed delay caused by `useDeferredValue` itself"* |
| Needs `memo` on the heavy child | Not necessarily | **Yes**: *"This optimization requires `SlowList` to be wrapped in `memo`"* |
| Network | Does not reduce requests | *"`useDeferredValue` does not by itself prevent extra network requests."* Debounce or cancel those ([01 §12](./01-DATA-FETCHING-FUNDAMENTALS.md#12-client-side-of-search)) |
| Text inputs | *"Transition updates can't be used to control text inputs."* | Keeps the input itself urgent |

```tsx
// Tested: tsc 5.9.3 --noEmit --strict against react 18.3.1, @types/react 18.3.32 (type-check only)
import {
  lazy, memo, Suspense, useDeferredValue, useMemo, useState, useTransition,
} from 'react';

export interface Order { id: string; number: string; customer: string; status: string; totalCents: number }

// ---- 1. useDeferredValue: keep the input urgent, let the heavy list lag behind ---------------
const SlowFilteredList = memo(function SlowFilteredList({ orders, text }: { orders: Order[]; text: string }) {
  const needle = text.toLowerCase();
  const visible = useMemo(
    () => orders.filter((o) => o.customer.toLowerCase().includes(needle) || o.number.includes(needle)),
    [orders, needle],
  );
  return <ul>{visible.slice(0, 500).map((o) => <li key={o.id}>#{o.number} {o.customer}</li>)}</ul>;
});

export function InMemoryOrderFilter({ orders }: { orders: Order[] }) {
  const [text, setText] = useState('');
  const deferredText = useDeferredValue(text); // React 18 signature; React 19 adds an initialValue argument
  const isStale = text !== deferredText;
  return (
    <>
      <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Filter loaded orders" />
      {/* memo is required: during the urgent render deferredText is unchanged, so the list can skip */}
      <div style={{ opacity: isStale ? 0.6 : 1 }} aria-busy={isStale}>
        <SlowFilteredList orders={orders} text={deferredText} />
      </div>
    </>
  );
}

// ---- 2. useTransition: a non-urgent state change you own (switching a heavy view) -------------
type View = 'list' | 'by-governorate' | 'by-day';
const ByGovernorate = lazy(() => import('./views/ByGovernorate')); // declared at module level, never inside a component
const ByDay = lazy(() => import('./views/ByDay'));

export function OrdersViews({ orders }: { orders: Order[] }) {
  const [view, setView] = useState<View>('list');
  const [isPending, startTransition] = useTransition();
  const select = (v: View) => startTransition(() => setView(v)); // React 18: the callback must be synchronous
  return (
    <>
      <div role="tablist" aria-busy={isPending}>
        {(['list', 'by-governorate', 'by-day'] as const).map((v) => (
          <button key={v} role="tab" aria-selected={view === v} onClick={() => select(v)}>{v}</button>
        ))}
      </div>
      {/* The switch is a transition, so the view already on screen stays (with isPending) while the
          lazy chunk loads. The fallback would show only if this boundary had nothing on screen yet. */}
      <Suspense fallback={<p>Loading view…</p>}>
        {view === 'list' && <SlowFilteredList orders={orders} text="" />}
        {view === 'by-governorate' && <ByGovernorate orders={orders} />}
        {view === 'by-day' && <ByDay orders={orders} />}
      </Suspense>
    </>
  );
}
```

**Deferring vs debouncing.** Debouncing waits a fixed time and runs on every device the same way. React's docs say `useDeferredValue` *"is better suited to optimizing rendering because it is deeply integrated with React itself and adapts to the user's device"*. Use both together: debounce the *request* ([01](./01-DATA-FETCHING-FUNDAMENTALS.md#121-debouncing-vs-throttling)) and defer the *rendering*.

**React 19 changes (not available on React 18.3):**

- `useDeferredValue(value, initialValue)`: *"We've added an `initialValue` option to `useDeferredValue`"*. On first render it returns `initialValue` and schedules a background render with the real value ([React 19 blog](https://react.dev/blog/2024/12/05/react-19)). `@types/react` 18 declares only `useDeferredValue<T>(value: T): T`.
- **Async transitions ("Actions"):** *"In React 19, we're adding support for using async functions in transitions to handle pending states, errors, forms, and optimistic updates automatically."* In the React 18 types, the transition callback must return `void`. The current docs still say that state updates *after* an `await` must be wrapped in another `startTransition`: *"This is a known limitation that we will fix in the future"* ([startTransition](https://react.dev/reference/react/startTransition)).

**Suspense behaviour that matters for data UIs** ([Suspense](https://react.dev/reference/react/Suspense)):

- Only Suspense-enabled sources trigger it: `lazy`, `use` on a cached Promise, Suspense-enabled frameworks, and libraries such as TanStack Query's `useSuspenseQuery`. A plain `useEffect` fetch is invisible to it: *"Suspense can't see this fetch, so its fallback never shows"*.
- **Nested boundaries reveal in sequence:** *"When a component suspends, the closest parent Suspense component shows the fallback. This lets you nest multiple Suspense components to create a loading sequence."* Wrap the shell and each independent widget separately.
- **Content that is already visible is not hidden by a transition:** the fallback is shown again *"unless the update causing it was caused by `startTransition` or `useDeferredValue`"*. This is why tab and route switches use transitions. React Router's data APIs do too.
- *"React reveals suspended content at most once every 300ms, measured from the last reveal."* This is from the current docs; which React version introduced this throttling was not checked **(unverified for React 18.3)**.

### 5.7 How these keep INP low

INP measures the delay from an interaction to the next frame ([09](./09-PERFORMANCE-BENCHMARKING.md)). web.dev splits each interaction into input delay, processing duration and presentation delay ([Optimize INP](https://web.dev/articles/optimize-inp)). Mapped to the tools above:

| INP phase | Large-data cause | Tool |
|---|---|---|
| Input delay | A long task already running (a parse, a big render) | Yield ([§6.4](#64-long-tasks-and-yielding)); a worker ([§7](#7-off-the-main-thread-web-workers-and-offscreencanvas)) |
| Processing | The event handler re-renders a huge tree synchronously | Transitions / deferred values; colocated state; `memo` |
| Presentation delay | Style, layout and paint over a huge DOM | Virtualization; `content-visibility`; no forced layouts |

---

## 6. The browser: DOM size, layout, long tasks

### 6.1 Large DOM cost

The Lighthouse thresholds are quoted in [§1](#1-why-large-lists-are-slow-the-cost-model). Note that *"This audit has moved into the Optimize DOM size insight as of Lighthouse 13"* ([Chrome for Developers](https://developer.chrome.com/docs/lighthouse/performance/dom-size)). The page lists three costs: network and load (nodes that are not visible at first load), runtime (styles and layout over many nodes), and memory. web.dev adds that *"the principal way to reduce DOM size is to reduce DOM depth"* (wrapper `div`s per cell multiply quickly) ([DOM size and interactivity](https://web.dev/articles/dom-size-and-interactivity)).

**Recommendation for tables:** count *elements per row × rows rendered*. A cell with an icon, a badge and a tooltip wrapper can be 6 elements. Flatten cell markup before tuning anything else.

### 6.2 Layout thrashing

*"Layout thrashing—sometimes called forced synchronous layout—is a rendering performance problem where layout occurs synchronously. It occurs when you update styles in JavaScript, and then read them in the same task"* ([Optimize INP](https://web.dev/articles/optimize-inp)). The same page explains why it is slow: reading a style value right after changing styles forces the browser to do layout work synchronously that it would otherwise have done later. In a loop over rows it repeats: write a style, read `offsetHeight`, write again, read again. The usual fix (recommendation) is to do all the reads first, then all the writes, so layout runs once.

```ts
// Illustrative — the anti-pattern and the fix
function badAutoSize(rows: HTMLElement[]) {
  for (const r of rows) {
    r.style.height = 'auto';               // write
    r.style.height = `${r.scrollHeight}px`; // read (forces layout) then write — repeated N times
  }
}
function goodAutoSize(rows: HTMLElement[]) {
  for (const r of rows) r.style.height = 'auto';             // all writes
  const heights = rows.map((r) => r.scrollHeight);            // all reads: one layout
  rows.forEach((r, i) => { r.style.height = `${heights[i]}px`; }); // all writes
}
```

Virtualizers measure with `ResizeObserver`, which avoids this pattern. TanStack's docs explain that its callbacks *"already execute at an optimal time in the browser's rendering pipeline (after layout, before paint)"*. Your own code inside a row (auto-sizing text areas, measuring tooltips) can still thrash.

### 6.3 content-visibility and contain-intrinsic-size

**What.** *"The `content-visibility` CSS property controls whether or not an element renders its contents at all, along with forcing a strong set of containments, allowing user agents to potentially omit large swathes of layout and rendering work until it becomes needed"* ([MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/content-visibility)). With `auto`, an off-screen element skips its rendering work. The element *"gains `layout`, `style` and `paint` containment"*, plus size containment while off-screen ([web.dev](https://web.dev/articles/content-visibility)).

**`contain-intrinsic-size`** gives skipped elements a placeholder size, so the scrollbar does not collapse. *"The `auto` keyword for `contain-intrinsic-size` causes the browser will remember the last-rendered size, if any, and use that instead of the developer-provided placeholder size"* (web.dev; MDN: *"A remembered value of the "normally rendered" element size if one exists and the element is skipping its contents"*).

```css
/* Illustrative: chunk a long, document-like list into sections of ~50 rows */
.order-section {
  content-visibility: auto;
  contain-intrinsic-size: auto 2400px; /* ~50 rows × 48px; remembered after the first render */
}
```

web.dev's example went *"from 232ms to 30ms"* of rendering time on initial load. That is their page, not a general number.

| | Virtualization | `content-visibility: auto` |
|---|---|---|
| DOM nodes | Only the window | **All** (memory and React work are not reduced) |
| Rendering work | Only the window | Skipped off-screen |
| Find-in-page / accessibility tree | Only rendered rows | Content stays in the DOM and the accessibility tree; it *"can be searched for on the page"* |
| React render cost of N items | Avoided | Still paid |
| Code | Library + layout changes | One CSS rule |
| Best for | Thousands of interactive rows | Long pages of static sections, moderate N |

**Support (MDN browser-compat-data 8.1.13):** `content-visibility` Chrome 85, Firefox 125, Safari 18. The `auto` value in Safari only from **26**. `contain-intrinsic-size` Chrome 83, Firefox 107, Safari 17. The `contentvisibilityautostatechange` event Chrome 108, Firefox 130, Safari 18.

### 6.4 Long tasks and yielding

*"Any task that takes longer than 50 milliseconds is a long task"*. While a task runs, *"The browser blocks interactions from occurring"* ([Optimize long tasks](https://web.dev/articles/optimize-long-tasks)). A big sort, a filter over 100k rows, or a `JSON.parse` of 20 MB is a long task.

**Yielding.** Split the work and give the main thread back between chunks. web.dev's helper uses `scheduler.yield()` with a `setTimeout` fallback. `scheduler.yield()` *"is used for yielding to the main thread during a task and continuing execution later, with the continuation scheduled as a prioritized task"* ([MDN Scheduler.yield](https://developer.mozilla.org/en-US/docs/Web/API/Scheduler/yield)). web.dev also says of `isInputPending()`: *"We no longer recommend using this API"*.

```ts
// Tested: node 24.19.0 (node/test-yield.ts; exercises the setTimeout fallback) and tsc --noEmit (DOM lib)
// Break a long loop into chunks and give the main thread back between chunks.

type SchedulerWithYield = { yield?: () => Promise<void> };

export function yieldToMain(): Promise<void> {
  const s = (globalThis as { scheduler?: SchedulerWithYield }).scheduler;
  if (s?.yield) return s.yield(); // Chromium 129+, Firefox 142+ (MDN BCD); not Safari
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Process items, yielding whenever a chunk has run for more than budgetMs. */
export async function processInChunks<T>(
  items: readonly T[],
  work: (item: T, index: number) => void,
  { budgetMs = 8, signal }: { budgetMs?: number; signal?: AbortSignal } = {},
): Promise<void> {
  let sliceStart = performance.now();
  for (let i = 0; i < items.length; i++) {
    signal?.throwIfAborted();
    work(items[i]!, i);
    if (performance.now() - sliceStart > budgetMs) {
      await yieldToMain();
      sliceStart = performance.now();
    }
  }
}
```

The Node test shows the mechanism with the `setTimeout` fallback. With 8 ms chunks, a timer queued at the start ran after about 31,000–37,000 of 300,000 items (two runs). In the blocking loop it ran only after all 300,000.

**Support (BCD 8.1.13):**

| API | Chrome | Firefox | Safari | Use for |
|---|---|---|---|---|
| `scheduler.yield()` | 129 | 142 | **No** | Chunking urgent-but-long work; feature-detect and fall back |
| `scheduler.postTask()` | 94 | 142 | **No** | Prioritized background tasks |
| `requestIdleCallback()` | 47 | 55 | **No** (Technology Preview behind a flag) | Low-priority work when idle. MDN: *"A `timeout` option is strongly recommended for required work, as otherwise it's possible multiple seconds will elapse before the callback is fired."* ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Window/requestIdleCallback)) |

**Yielding vs a worker:** yielding keeps the total work on the main thread but lets input in between. A worker removes it from the main thread. Use yielding for work that touches the DOM or React state, and a worker for pure computation over big data.

---

## 7. Off the main thread: Web Workers and OffscreenCanvas

### 7.1 Web Workers

**What.** A worker runs JavaScript on another thread. MDN: *"you can't directly manipulate the DOM from inside a worker"*, and messages go through `postMessage()`: *"The data is copied rather than shared."* ([Using Web Workers](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Using_web_workers)).

**The cost of the copy.** `postMessage` uses the structured clone algorithm. It also cannot clone functions or DOM nodes (*`DataCloneError`*), does not walk the prototype chain, and drops class private fields ([structured clone](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Structured_clone_algorithm)). **Transferable objects** avoid the copy: *"when an `ArrayBuffer` is transferred between threads, the memory resource that it points to is literally moved between contexts in a fast and efficient zero-copy operation"*. Afterwards *"the original object is no longer usable"* ([Transferable objects](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Transferable_objects)).

**Measured (Node 24 `structuredClone` and `worker_threads`, single run, Apple M4 Pro):**

| Operation | 10,000 rows | 100,000 rows |
|---|---|---|
| `structuredClone(rows)` (5-field objects) | 3.5 ms | ~36 ms |
| Transfer an `Int32Array` index permutation | ~0 ms | ~0–0.1 ms |
| Filter + sort by text with `Intl.Collator` (main thread) | 1.8 ms | ~21 ms |
| Sort all rows by a number (main thread) | 2.2 ms | ~38 ms |
| Worker: load rows once (clone) / query round trip with transferred result | — | ~48 ms / ~3.4 ms |

What this shows (as a design rule, **recommendation**):

1. **Do not send rows back and forth.** Cloning 100k objects costs about as much as sorting them, so a worker that receives and returns row arrays on every keystroke saves nothing.
2. **Send the dataset once, return indexes.** The worker keeps the rows. Each query returns an `Int32Array` permutation (transferred, zero-copy). The main thread maps only the *visible window* (`rows[indexes[i]]`) for the virtualizer. TanStack Table's experimental worker plugin uses the same design: it *"posts back compact results (transferable index permutations…)"* ([worker row models](https://tanstack.com/table/latest/docs/guide/worker-row-models)).
3. **Better still, let the worker fetch and parse.** Then the rows never touch the main thread, and only the visible slice is posted back ([§7.3](#73-large-json-parse-cost)).

The worker below imports a pure module, `filter-sort-core.ts` (47 lines, run under Node; [Appendix A](#appendix-a-test-files-and-what-they-showed)). It has two functions. `buildSearchIndex(rows)` lowercases the searchable text once per dataset. `queryIndexes(rows, searchIndex, { status?, text?, sort: { key, dir } })` collects matching row positions into an `Int32Array`, then sorts the positions with `Intl.Collator` (text) or by number, with the row `id` as a tie-breaker. It returns the array, whose buffer can be transferred.

```ts
// Tested: tsc 5.9.3 --noEmit --strict with lib WebWorker (type-check only); the core it calls is run in node
/// <reference lib="webworker" />
import { buildSearchIndex, queryIndexes, type OrderRow, type RowQuery } from './filter-sort-core';

export type WorkerRequest =
  | { type: 'load'; rows: OrderRow[] } // structured clone: paid once per dataset
  | { type: 'query'; id: number; query: RowQuery };
export type WorkerResponse =
  | { type: 'loaded'; count: number }
  | { type: 'result'; id: number; indexes: Int32Array; ms: number }
  | { type: 'error'; id: number | null; message: string };

declare const self: DedicatedWorkerGlobalScope;
let rows: OrderRow[] = [];
let search: string[] = [];

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data;
  try {
    if (msg.type === 'load') {
      rows = msg.rows;
      search = buildSearchIndex(rows); // build once, reuse on every keystroke
      self.postMessage({ type: 'loaded', count: rows.length } satisfies WorkerResponse);
      return;
    }
    const t0 = performance.now();
    const indexes = queryIndexes(rows, search, msg.query);
    const res: WorkerResponse = { type: 'result', id: msg.id, indexes, ms: performance.now() - t0 };
    self.postMessage(res, [indexes.buffer]); // transfer: zero-copy, the worker's copy is detached
  } catch (err) {
    const res: WorkerResponse = { type: 'error', id: msg.type === 'query' ? msg.id : null, message: String(err) };
    self.postMessage(res);
  }
};
```

```ts
// Tested: tsc 5.9.3 --noEmit --strict (DOM lib) against @types/react 18.3.32 (type-check only; not run in a browser)
import { useEffect, useRef, useState } from 'react';
import type { OrderRow, RowQuery } from './filter-sort-core';
import type { WorkerRequest, WorkerResponse } from './orders.worker';

/**
 * Keeps a dataset in a worker and returns the index permutation for the latest query.
 * - latest-wins: replies to older requests are dropped (request ids)
 * - a new dataset invalidates in-flight replies, so old indexes are never applied to new rows
 * - the worker is terminated on unmount
 */
export function useOrdersWorker(rows: OrderRow[] | undefined, query: RowQuery) {
  const workerRef = useRef<Worker | null>(null);
  const latestId = useRef(0);
  const [ready, setReady] = useState(false);
  const [requested, setRequested] = useState(0);
  const [result, setResult] = useState<{ id: number; indexes: Int32Array } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const worker = new Worker(new URL('./orders.worker.ts', import.meta.url), { type: 'module' });
    workerRef.current = worker;
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const msg = e.data;
      if (msg.type === 'loaded') setReady(true);
      else if (msg.type === 'result') {
        if (msg.id === latestId.current) { setResult({ id: msg.id, indexes: msg.indexes }); setError(null); }
      } else if (msg.id === null || msg.id === latestId.current) setError(msg.message);
    };
    worker.onerror = (e) => setError(e.message || 'worker failed');
    return () => {
      worker.terminate(); // frees the worker's copy of the dataset
      workerRef.current = null;
    };
  }, []);

  // New dataset: invalidate replies in flight, clear old indexes, send the rows (one structured clone)
  useEffect(() => {
    if (!rows || !workerRef.current) return;
    latestId.current++;
    setResult(null);
    setReady(false);
    workerRef.current.postMessage({ type: 'load', rows } satisfies WorkerRequest);
  }, [rows]);

  // Messages are processed in order, so a query sent after 'load' always runs on the new rows.
  // `query` must be referentially stable (memoize it in the caller), or this effect runs every render.
  useEffect(() => {
    if (!ready || !workerRef.current) return;
    const id = ++latestId.current;
    setRequested(id);
    workerRef.current.postMessage({ type: 'query', id, query } satisfies WorkerRequest);
  }, [ready, query]);

  return {
    ready, // false while the worker is (re)loading the dataset
    indexes: result?.indexes ?? null, // map indexes[i] -> rows[indexes[i]] for the visible window only
    isComputing: ready && error === null && result?.id !== requested,
    error,
  };
}
```

Edge cases handled in the hook: replies to superseded queries are ignored (latest-wins, the same idea as [01 §12.3](./01-DATA-FETCHING-FUNDAMENTALS.md#123-race-conditions-and-out-of-order-responses)). A new dataset invalidates replies in flight and clears old indexes, so indexes for the old array are never applied to new rows. The worker is terminated on unmount (and, in React 18 StrictMode development, created twice). `new Worker(new URL('./x.worker.ts', import.meta.url), { type: 'module' })` is the form bundlers such as Vite detect. TanStack's worker docs also note that this expression *"must live in your code so your bundler can discover and bundle the worker file"*.

**Comlink.** Instead of hand-written messages, [Comlink](https://github.com/GoogleChromeLabs/comlink) wraps a worker in a Proxy: *"At a more abstract level it is an RPC implementation for `postMessage` and ES6 Proxies"*. Its README gives a size of *"~1.1k brotli'd"*. Arguments and results are still structured-cloned. The README's `Comlink.transfer(value, transferables)` wraps a value so that its buffers are transferred instead of copied, e.g. `Comlink.transfer(data, [data.buffer])`.

**When not to use a worker:** the work takes a few milliseconds (the round trip and the code complexity cost more), the work needs the DOM, or the data is server-paged anyway (filter on the server, [05](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md)).

### 7.2 OffscreenCanvas for charts

*"The `OffscreenCanvas` interface provides a canvas that can be rendered off screen, decoupling the DOM and the Canvas API"*. *"Rendering operations can also be run inside a worker context"*, and an `OffscreenCanvas` is itself transferable ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas)). For a chart over 100k points, the main thread calls `canvas.transferControlToOffscreen()`, transfers the result to a worker, and the worker draws.

**Support (BCD 8.1.13):** `OffscreenCanvas` and `transferControlToOffscreen` Chrome 69, Firefox 105, Safari 16.4. The 2D context in Safari 16.4, WebGL/WebGL2 contexts in Safari 17. Charting libraries differ in whether they can run inside a worker. Check the one you use **(not surveyed here)**. Downsampling points on the server or in a worker before drawing is usually the bigger win (recommendation).

### 7.3 Large JSON parse cost

[`JSON.parse`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/JSON/parse) is a synchronous function: nothing else runs on that thread until it returns. **Measured** (Node 24, one run; order-like rows with a nested object and array):

| Rows | JSON size | `JSON.parse` |
|---|---|---|
| 10,000 | 1.9 MiB | ~4 ms |
| 100,000 | 19.6 MiB | ~50 ms |
| 500,000 | 99.7 MiB | ~231 ms |

At 100k rows this is already a long task on a fast laptop, and a phone will be slower. Whether `Response.json()` parses off the main thread in browsers was not verified **(unverified)**. Treat it as main-thread work. The options, in order of preference (recommendation):

1. **Fetch less:** a page, not the whole dataset ([02](./02-PAGINATION-AND-INFINITE-SCROLLING.md)), and only the needed fields ([05](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md)).
2. **Stream and parse incrementally** (NDJSON and similar): covered in [06](./06-REALTIME-AND-STREAMING-DATA.md).
3. **Fetch and parse inside a worker**, and keep the data there ([§7.1](#71-web-workers)). Posting the parsed rows back to the main thread costs a structured clone of similar size, so return only what is displayed.

A related V8 note (2019): for large static data embedded in JavaScript, `JSON.parse('…')` is faster than an object literal, *"A good rule of thumb is to apply this technique for objects of 10 kB or larger"* ([V8 blog, The cost of JavaScript in 2019](https://v8.dev/blog/cost-of-javascript-2019)). That is about *script* parsing, not about API responses.

---

## 8. Large client-side datasets and memory

### 8.1 IndexedDB for large datasets

This section covers IndexedDB as a **data store** for big client-side datasets (offline lists, local-first analytics). IndexedDB as a *query-cache persister* is covered in [03 §3.4](./03-CACHING-AND-STATE-MANAGEMENT.md#34-indexeddb-as-a-cache-and-as-a-query-cache-persister).

*"IndexedDB is a low-level API for client-side storage of significant amounts of structured data, including files/blobs. This API uses indexes to enable high-performance searches of this data."* Operations *"are done asynchronously, so as not to block applications"*, and it is available in workers ([MDN IndexedDB](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API)). It stores anything the structured clone algorithm supports. Reading a page through an **index + cursor** avoids loading everything into memory. That is the same keyset idea as on the server ([02 §7](./02-PAGINATION-AND-INFINITE-SCROLLING.md#7-keyset-seek-pagination)).

```ts
// Tested: tsc 5.9.3 --noEmit --strict (DOM lib) (type-check only; not run in a browser)
// A tiny IndexedDB store for a large client-side dataset, with quota checks and a persistence request.

const DB = 'saturn-cache';
const STORE = 'orders';

export function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const os = req.result.createObjectStore(STORE, { keyPath: 'id' });
      os.createIndex('by_created_at', 'createdAt'); // an index enables range reads without loading everything
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function putMany<T>(db: IDBDatabase, rows: readonly T[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite'); // one transaction for the whole batch
    for (const r of rows) tx.objectStore(STORE).put(r);
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error); // QuotaExceededError lands here when the origin is full
  });
}

/** Read one page by index range, newest first, without loading the whole store into memory. */
export function readNewest<T>(db: IDBDatabase, limit: number, before?: number): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const range = before === undefined ? null : IDBKeyRange.upperBound(before, true);
    const req = db.transaction(STORE).objectStore(STORE).index('by_created_at').openCursor(range, 'prev');
    const out: T[] = [];
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor || out.length >= limit) return resolve(out);
      out.push(cursor.value as T);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

export async function storageStatus() {
  const { usage = 0, quota = 0 } = await navigator.storage.estimate(); // an estimate, not exact
  const persisted = await navigator.storage.persisted();
  return { usage, quota, persisted };
}

/** Ask once, after a meaningful user action; browsers may grant or deny without a prompt. */
export async function requestPersistence(): Promise<boolean> {
  if (!navigator.storage?.persist) return false;
  return navigator.storage.persist();
}
```

### 8.2 Quotas, eviction and persistence

From MDN's [Storage quotas and eviction criteria](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria):

| | What the docs say |
|---|---|
| Default mode | *"Best-effort"*: data persists while the origin is below quota, the device has space, and the user does not clear it |
| Firefox quota (best-effort) | The smaller of 10% of the disk or 10 GiB (the group limit). Persistent: up to 50% of the disk, capped at 8 TiB |
| Chrome / Chromium | *"an origin can store up to 60% of the total disk size in both persistent and best-effort modes"* |
| Safari (macOS 14 / iOS 17+) | About 60% of the disk for browser apps; about 15% for apps that embed web content |
| Web Storage (`localStorage`) | 5 MiB per origin. *Not* for large data |
| Over quota | Writes fail with `QuotaExceededError`; wrap writes in `try…catch` |
| Eviction under storage pressure | *"Browsers use a Least Recently Used (LRU) policy"*, origin by origin. Persistent origins are skipped |
| Safari proactive eviction | With tracking prevention, data from an origin with no user interaction in the last seven days of browser use is deleted |
| All or nothing | *"When an origin's data is evicted by the browser, all of its data, not parts of it, is deleted at the same time."* |
| `navigator.storage.estimate()` | Returns an estimate, not exact usage |
| `navigator.storage.persist()` | *"returns a Promise that resolves to `true` if permission is granted and bucket mode is persistent, and `false` otherwise. The browser may or may not honor the request"* ([MDN persist](https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/persist)). Firefox prompts the user; Safari and Chromium decide automatically. BCD: Chrome 55, Firefox 57, Safari 15.2 |

**Recommendation:** treat client storage as a cache that can disappear at any time. Keep the server as the source of truth (as SATURN does with Shopify), and handle "empty after eviction" the same way as a first visit.

### 8.3 Memory management

| Leak or bloat | How it happens in data UIs | Fix |
|---|---|---|
| **Detached DOM nodes** | A node is *"removed from the DOM tree but some JavaScript still references it"* ([Chrome DevTools, memory problems](https://developer.chrome.com/docs/devtools/memory-problems)), e.g. a row element kept in a `Map` after the row unmounts | Delete refs in the ref callback when called with `null`; key maps by id and clean them on unmount |
| **Retained closures** | Event listeners or `setInterval` callbacks that close over large arrays and are never removed | Clean up in the Effect's return; `AbortController` for listeners |
| **Caches that only grow** | Infinite lists that keep every page; memoization maps keyed by unbounded input; worker datasets never released | `maxPages` (when indexes need not be stable) and `gcTime` for TanStack Query ([02](./02-PAGINATION-AND-INFINITE-SCROLLING.md#13-infinite-scrolling), [03](./03-CACHING-AND-STATE-MANAGEMENT.md)); `maxBlocksInCache` for AG Grid; LRU caps; `worker.terminate()` |
| **Duplicate copies** | The raw response, a normalized copy, a filtered copy and a sorted copy all kept alive | Derive with indexes (`Int32Array`) instead of copied arrays ([§7.1](#71-web-workers)) |
| **Too much DOM** | Rendering every row | Virtualize ([§2](#2-virtualization-windowing)) |

Find leaks with heap snapshots: in the Memory panel, type `Detached` in the class filter to list detached DOM trees (Chrome DevTools). The methodology is in [09](./09-PERFORMANCE-BENCHMARKING.md).

---

## 9. Client-side search, filter and sort of in-memory data

**When it is OK (recommendation, not a fact).** If the full dataset is already on the client and is under roughly **10,000 rows** of modest width, plain array filter and sort on the main thread usually finishes in a few milliseconds. In the Node run above: 1.8–2.2 ms at 10k rows, and 21–38 ms at 100k rows, which is a long task on slower devices. TanStack Table's docs agree that a few thousand rows are *"often practical in the browser"*, and they ask you to measure with representative data and target hardware.

**When it is wrong.** When the client holds only some of the rows (server paging), a client-side filter or sort produces results that *look* complete but are not: *"Client-side filtering after server-side pagination can hide rows on the current page without finding matches on other pages"* ([TanStack Table](https://tanstack.com/table/latest/docs/guide/client-side-vs-server-side)). Then filter, sort and search on the server ([05](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md)), and debounce the input ([01 §12.4](./01-DATA-FETCHING-FUNDAMENTALS.md#124-search-as-you-type-with-tanstack-query)).

**Techniques, cheapest first:**

1. **Precompute search keys once per dataset** (lowercased, accent-folded strings), not on every keystroke (`buildSearchIndex` in [§7.1](#71-web-workers)).
2. **Keep the input urgent and the list deferred** with `useDeferredValue` + `memo` ([§5.6](#56-concurrent-rendering-transitions-and-deferred-values)).
3. **Index structures for repeated queries:** a `Map<status, Int32Array>` for equality facets; pre-sorted index arrays per sortable column (a sort becomes a lookup, and a filter becomes an intersection); an inverted index (token → row ids) for word search. These are recommendations. Their cost is memory per index.
4. **A worker** when one query takes more than a frame budget, with index permutations as results ([§7.1](#71-web-workers)).
5. **A search library** for fuzzy or full-text search on the client. **Fuse.js** describes itself as *"a lightweight, zero-dependency fuzzy-search library"* designed for *"searching small-to-medium datasets on the client side"* ([Fuse.js](https://github.com/krisk/Fuse)). **MiniSearch** is *"a tiny but powerful in-memory fulltext search engine"* for data that *"can fit locally in the process memory"* ([MiniSearch](https://github.com/lucaong/minisearch)). Neither was benchmarked here. Comparisons of search tools are in [07](./07-TOOLS-AND-TECHNOLOGY-COMPARISON.md).

**Always use a unique tie-breaker in client sorts** (`… || a.id - b.id`), for the same reason as on the server ([02 §6](./02-PAGINATION-AND-INFINITE-SCROLLING.md#6-stable-sort-order-and-the-unique-tie-breaker)): equal keys otherwise produce an order that can change between runs, and rows jump.

---

## 10. UI states: loading, empty, partial, error

The *policy* (what to retry, how long to wait, what to tell the user) is in [10](./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md). This section covers the rendering mechanics.

| State | Detect (TanStack Query v5) | Render |
|---|---|---|
| **First load** | `status === 'pending'` | A skeleton shaped like the result (same row height as `estimateSize`, so nothing jumps), with `aria-busy` |
| **Empty** | Success and zero rows | An explanation plus the next action ("No orders match these filters", a "Clear filters" button). Not a blank table |
| **Refreshing in the background** | `isFetching && !isPending` | Keep the data; a small indicator only |
| **New key loading, old data shown** | `isPlaceholderData` (with `placeholderData: keepPreviousData`) | Dim the old rows, `aria-busy`; do not trigger fetch-more ([§4](#4-integrated-example-a-100k-row-server-paged-table)) |
| **Partial: a next page failed** | `isFetchNextPageError` (`data` still holds the loaded pages) | Keep the rows; an inline Retry at the end ([§4](#4-integrated-example-a-100k-row-server-paged-table), [02 §13](./02-PAGINATION-AND-INFINITE-SCROLLING.md#13-infinite-scrolling)) |
| **Partial: one widget failed** | That widget's query errors | An error boundary around that widget only (below) |
| **Total failure** | `!data` and error | A full error with Retry (`refetch`) |

**Error boundaries.** An error boundary catches errors thrown *while rendering* below it and shows a fallback. React's docs:

- It is still a class component: *"There is currently no way to write an Error Boundary as a function component. However, you don't have to write the Error Boundary class yourself. For example, you can use `react-error-boundary` instead."*
- It does **not** catch errors in event handlers, server-side rendering, the boundary itself, or *"Asynchronous code (e.g. `setTimeout` or `requestAnimationFrame` callbacks)"*. The exception is the `startTransition` function from `useTransition`: errors thrown inside the transition function are caught ([Component](https://react.dev/reference/react/Component)). A rejected `fetch` in a `useEffect` is invisible to boundaries unless you store the error and throw it during render, which is what TanStack Query's `throwOnError` does.
- Granularity: React's docs suggest a boundary around a list and around each item where it makes sense, *"However, it wouldn't make sense to place a boundary around every avatar."*

**TanStack Query integration** ([Suspense guide](https://tanstack.com/query/latest/docs/framework/react/guides/suspense)):

- With `useSuspenseQuery`, loading goes to `<Suspense>` and errors go to the nearest boundary. By default only when there is no data to show: the default is `throwOnError: (error, query) => typeof query.state.data === 'undefined'`.
- `placeholderData` does not exist for suspense queries. *"To prevent the UI from being replaced by a fallback during an update, wrap your updates that change the QueryKey into startTransition."*
- After an error, the boundary's "Try again" must also reset the query's error state. Use `QueryErrorResetBoundary` (or `useQueryErrorResetBoundary`) and pass its `reset` to the boundary's `onReset`.

```tsx
// Tested: tsc 5.9.3 --noEmit --strict against react-error-boundary 6.1.7, @tanstack/react-query 5.108.7,
// @types/react 18.3.32 (type-check only)
import { Suspense } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { QueryErrorResetBoundary, useSuspenseQuery } from '@tanstack/react-query';

interface Summary { orders: number; codPendingCents: number }
declare function fetchSummary(signal: AbortSignal): Promise<Summary>;

function SummaryCard() {
  // Suspends while loading; throws to the nearest error boundary when it fails with no data to show
  const { data } = useSuspenseQuery({ queryKey: ['dashboard', 'summary'], queryFn: ({ signal }) => fetchSummary(signal) });
  return <p>{data.orders} orders · COD pending {(data.codPendingCents / 100).toFixed(2)}</p>;
}

// One widget fails, the rest of the dashboard stays. "Try again" resets the boundary AND the query error.
export function SummaryWidget() {
  return (
    <QueryErrorResetBoundary>
      {({ reset }) => (
        <ErrorBoundary
          onReset={reset}
          fallbackRender={({ error, resetErrorBoundary }) => (
            <div role="alert">
              Could not load the summary{error instanceof Error ? `: ${error.message}` : ''}.{' '}
              <button type="button" onClick={() => resetErrorBoundary()}>Try again</button>
            </div>
          )}
        >
          <Suspense fallback={<div aria-busy="true" style={{ height: 48, background: '#eee' }} />}>
            <SummaryCard />
          </Suspense>
        </ErrorBoundary>
      )}
    </QueryErrorResetBoundary>
  );
}
```

---

## 11. Choosing a fix

```mermaid
flowchart TD
    A["The list feels slow"] --> B["Measure in a production build with CPU throttling: Performance panel and React Profiler (doc 09)"]
    B --> C{"Where is the time?"}
    C -->|"Waiting for data, or a long task when the response lands"| D{"Is the whole dataset needed on the client?"}
    D -->|no| D1["Page or stream it: doc 02, doc 06. Fewer fields: doc 05"]
    D -->|yes| D2["Fetch and parse in a worker, return only visible rows: section 7"]
    C -->|"Scripting: React render on every keystroke or click"| E{"Is the same subtree re-rendering with unchanged props?"}
    E -->|yes| E1["Colocate state, pass children, memo plus stable props, or the React Compiler: section 5"]
    E -->|"no, the work itself is big"| E2{"Is it filter, sort or aggregate over many rows?"}
    E2 -->|yes| E3["useDeferredValue, precomputed keys, worker with index results: sections 5.6, 7, 9"]
    E2 -->|"no, it is the number of rows rendered"| F
    C -->|"Rendering: style, layout, paint"| F{"More rows than fit on screen?"}
    F -->|"yes, interactive rows"| F1["Virtualize: section 2. Table: TanStack Table plus Virtual"]
    F -->|"yes, static document-like sections"| F2["content-visibility auto plus contain-intrinsic-size: section 6.3"]
    F -->|no| F3["Flatten cell markup, remove forced layouts: sections 6.1 and 6.2"]
    C -->|"Memory grows over the session"| G["Heap snapshot: detached nodes, growing caches. Cap pages and blocks: section 8.3"]
```

**Quick reference by size (recommendations; measure on your target devices):**

| Rows on the client | Rendering | Filter / sort |
|---|---|---|
| < ~200 | Plain rendering | Inline, main thread |
| ~200 – 10,000 | Virtualize; `memo` rows | Main thread with `useDeferredValue`; precomputed keys |
| 10,000 – 100,000 | Virtualize rows (and columns if wide) | A worker with index results, or move to the server |
| > 100,000, or partial data | Virtualize + infinite or virtual pagination ([02](./02-PAGINATION-AND-INFINITE-SCROLLING.md)) | Server-side ([05](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md)) |

The whole-system decision framework (dataset sizes, backend and caching together) is in [08](./08-PRODUCTION-ARCHITECTURE.md).

---

## Related documents

- [01 — Data-Fetching Fundamentals](./01-DATA-FETCHING-FUNDAMENTALS.md): streaming SSR, prefetching code and data, debounce/throttle, `AbortController`, race conditions, search-as-you-type.
- [02 — Pagination and Infinite Scrolling](./02-PAGINATION-AND-INFINITE-SCROLLING.md): `useInfiniteQuery`, the `IntersectionObserver` sentinel, `isFetchNextPageError`, `maxPages`, virtual pagination (fetching the page for a row index), cursor APIs, total counts.
- [03 — Caching and State Management](./03-CACHING-AND-STATE-MANAGEMENT.md): `staleTime`/`gcTime`, IndexedDB as a cache persister, URL state for sort and filters, restoring cached pages after "back".
- [05 — Backend and Database Optimization](./05-BACKEND-AND-DATABASE-OPTIMIZATION.md): server-side filtering, sorting and search; payload minimization.
- [06 — Real-time and Streaming Data](./06-REALTIME-AND-STREAMING-DATA.md): streaming JSON/NDJSON, progressive rendering of streamed rows, large exports.
- [07 — Tools and Technology Comparison](./07-TOOLS-AND-TECHNOLOGY-COMPARISON.md): wider comparison of grid, virtualization and search libraries.
- [08 — Production Architecture](./08-PRODUCTION-ARCHITECTURE.md): the decision framework and how SATURN's screens map to these techniques.
- [09 — Performance Benchmarking](./09-PERFORMANCE-BENCHMARKING.md): INP, long tasks, React Profiler, heap snapshots, CPU throttling, how to measure the fixes in this document.
- [10 — Anti-patterns and Best Practices](./10-ANTI-PATTERNS-AND-BEST-PRACTICES.md): retry policy, error and empty-state policy, graceful degradation.

---

## Sources

All were fetched on 2026-12-12. React, TanStack, MDN and react-window pages were read as their source Markdown from the projects' own documentation repositories (`reactjs/react.dev`, `TanStack/virtual`, `TanStack/table`, `TanStack/query`, `mdn/content`, `bvaughn/react-window`). Several were also opened on the live site to confirm that it serves the same text (marked "live"). AG Grid, web.dev and Chrome for Developers pages were fetched from the live sites.

### Tier 1 — official documentation and specifications

**React** (react.dev)
- `memo`: https://react.dev/reference/react/memo
- `useMemo`: https://react.dev/reference/react/useMemo
- `useCallback`: https://react.dev/reference/react/useCallback
- `lazy`: https://react.dev/reference/react/lazy
- `<Suspense>`: https://react.dev/reference/react/Suspense
- `useTransition`: https://react.dev/reference/react/useTransition
- `startTransition`: https://react.dev/reference/react/startTransition
- `useDeferredValue` (live): https://react.dev/reference/react/useDeferredValue
- `<Profiler>`: https://react.dev/reference/react/Profiler
- `Component` (error boundaries): https://react.dev/reference/react/Component
- React Compiler introduction: https://react.dev/learn/react-compiler/introduction
- React Compiler installation: https://react.dev/learn/react-compiler/installation
- React Compiler `target` (live): https://react.dev/reference/react-compiler/target
- Rendering lists (keys): https://react.dev/learn/rendering-lists
- Preserving and resetting state: https://react.dev/learn/preserving-and-resetting-state
- React 19 release post: https://react.dev/blog/2024/12/05/react-19

**TanStack**
- Virtual, introduction: https://tanstack.com/virtual/latest/docs/introduction
- Virtual, Virtualizer API (live): https://tanstack.com/virtual/latest/docs/api/virtualizer
- Virtual, VirtualItem API: https://tanstack.com/virtual/latest/docs/api/virtual-item
- Virtual, React adapter (`useFlushSync`, `directDomUpdates`): https://tanstack.com/virtual/latest/docs/framework/react/react-virtual
- Virtual, infinite-scroll example source: https://github.com/TanStack/virtual/blob/main/examples/react/infinite-scroll/src/main.tsx
- Table, home (v9 is latest) (live): https://tanstack.com/table/latest
- Table, React virtualization guide (live): https://tanstack.com/table/latest/docs/framework/react/guide/virtualization
- Table, migrating to v9 (React): https://tanstack.com/table/latest/docs/framework/react/guide/migrating
- Table, React Compiler guide: https://tanstack.com/table/latest/docs/framework/react/guide/react-compiler
- Table, client-side vs server-side: https://tanstack.com/table/latest/docs/guide/client-side-vs-server-side
- Table, worker row models (experimental): https://tanstack.com/table/latest/docs/guide/worker-row-models
- Table, pagination (React): https://tanstack.com/table/latest/docs/framework/react/guide/pagination
- Table, column visibility (React): https://tanstack.com/table/latest/docs/framework/react/guide/column-visibility
- Table, virtualized infinite scrolling example source: https://github.com/TanStack/table/blob/main/examples/react/virtualized-infinite-scrolling/src/main.tsx
- Query, Suspense guide (`throwOnError`, `QueryErrorResetBoundary`): https://tanstack.com/query/latest/docs/framework/react/guides/suspense

**Other library vendors**
- React Virtuoso home (live): https://virtuoso.dev/
- React Virtuoso overview (live): https://virtuoso.dev/react-virtuoso/
- React Virtuoso `Virtuoso` API (live): https://virtuoso.dev/react-virtuoso/api-reference/virtuoso/
- react-window (README = API docs for 2.5.5): https://github.com/bvaughn/react-window
- react-window-infinite-loader: https://github.com/bvaughn/react-window-infinite-loader
- AG Grid row models (live): https://www.ag-grid.com/react-data-grid/row-models/
- AG Grid DOM virtualisation (live): https://www.ag-grid.com/react-data-grid/dom-virtualisation/
- AG Grid infinite row model (live): https://www.ag-grid.com/react-data-grid/infinite-scrolling/
- AG Grid accessibility (live): https://www.ag-grid.com/react-data-grid/accessibility/
- AG Grid licensing (live): https://www.ag-grid.com/react-data-grid/licensing/
- React Router route object (live): https://reactrouter.com/start/data/route-object

**MDN**
- Using Web Workers: https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Using_web_workers
- Transferable objects: https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Transferable_objects
- The structured clone algorithm: https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Structured_clone_algorithm
- `Worker.postMessage()`: https://developer.mozilla.org/en-US/docs/Web/API/Worker/postMessage
- IndexedDB API: https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API
- Storage quotas and eviction criteria: https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria
- `StorageManager.persist()`: https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/persist
- `StorageManager.estimate()`: https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/estimate
- `content-visibility`: https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/content-visibility
- `contain-intrinsic-size`: https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/contain-intrinsic-size
- `overflow-anchor`: https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/overflow-anchor
- `requestIdleCallback()`: https://developer.mozilla.org/en-US/docs/Web/API/Window/requestIdleCallback
- `Scheduler.yield()`: https://developer.mozilla.org/en-US/docs/Web/API/Scheduler/yield
- `OffscreenCanvas`: https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas
- `HTMLCanvasElement.transferControlToOffscreen()`: https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/transferControlToOffscreen
- `aria-rowcount`: https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Attributes/aria-rowcount
- `aria-rowindex`: https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Attributes/aria-rowindex
- `aria-setsize`: https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Attributes/aria-setsize
- `hidden` (`until-found`): https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/hidden
- `JSON.parse()`: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/JSON/parse
- Browser compatibility data, `@mdn/browser-compat-data` 8.1.13 (npm package, queried locally): https://github.com/mdn/browser-compat-data

**web.dev and Chrome for Developers**
- Content-visibility (live): https://web.dev/articles/content-visibility
- DOM size and interactivity (live): https://web.dev/articles/dom-size-and-interactivity
- Optimize long tasks (live): https://web.dev/articles/optimize-long-tasks
- Optimize INP (live): https://web.dev/articles/optimize-inp
- Lighthouse: Avoid an excessive DOM size (live): https://developer.chrome.com/docs/lighthouse/performance/dom-size
- DevTools: Fix memory problems (live): https://developer.chrome.com/docs/devtools/memory-problems

**Package registry (versions and release dates):** `npm view` for `@tanstack/react-table`, `@tanstack/react-virtual`, `@tanstack/react-query`, `react-virtuoso`, `react-window`, `react-window-infinite-loader`, `ag-grid-community`, `ag-grid-react`, `babel-plugin-react-compiler`, `react-compiler-runtime`, `react`, `react-router`, `@vitejs/plugin-react`, `fuse.js`, `minisearch`, `comlink`.

### Tier 2 — engineering and maintainer sources

- V8 blog, The cost of JavaScript in 2019 (live): https://v8.dev/blog/cost-of-javascript-2019
- Remix blog, Faster lazy loading (React Router 7.5 object `lazy`) (live): https://remix.run/blog/faster-lazy-loading
- Comlink README (Google Chrome Labs): https://github.com/GoogleChromeLabs/comlink
- Fuse.js README: https://github.com/krisk/Fuse
- MiniSearch README: https://github.com/lucaong/minisearch
- Published package source read for behaviour claims: `@tanstack/virtual-core` 3.14.34 `dist/esm/index.js` (defaults, `setOptions` merge, range calculation) and `@tanstack/query-core` 5.108.7 `infiniteQueryObserver.js` (`isFetchNextPageError`)

### Tier 3 — community

None used.

---

## Open questions / unverified

1. **Nothing here was rendered in a browser.** Scroll feel, measurement jitter, Firefox `<tr>` measurement and Safari behaviour of the integrated example are type-checked only.
2. **`overflow-anchor` in Safari:** TanStack Virtual's docs say Safari does not support scroll anchoring. MDN BCD 8.1.13 says Safari 27. Test on your target Safari versions.
3. **Table semantics with `display: grid/flex`:** whether current browsers still drop table roles when a table element's `display` changes was not verified. The example adds explicit roles defensively.
4. **Maximum scroll height:** browsers cap element height. A list of N rows × row height that exceeds the cap needs scaling or paging. The exact limits per browser were not verified.
5. **Library details not checked:** whether AG Grid recycles row DOM elements, and its auto row height; the licenses of TanStack Virtual, TanStack Table and react-window for these exact releases (historically MIT); React Compiler compatibility of TanStack Virtual, React Virtuoso and react-window.
6. **Suspense 300 ms reveal throttling:** documented on current react.dev; the React version that introduced it was not checked.
7. **`Response.json()` off-main-thread parsing** in browsers was not verified.
8. **`<FlexRender>` on React 18 at runtime:** the type error is confirmed. Whether the component works at runtime on React 18 was not tested.
9. **Virtuoso and inline `components`:** whether Virtuoso protects against components defined inline (a new type on every render) was not checked; the example avoids the pattern.
10. **Timings** are single observations from Node 24 on an Apple M4 Pro. Browsers and phones will differ. Re-measure with [09](./09-PERFORMANCE-BENCHMARKING.md)'s method before using them for decisions.
11. **TanStack Table v9 performance claims** (memory savings, 1M and 15M rows) are vendor statements and were not reproduced.
12. **Keyboard focus management in virtual lists** is general practice and was not checked against the WAI-ARIA Authoring Practices in this pass.

---

## Appendix A: test files and what they showed

All files are in the session scratchpad at `/private/tmp/claude-502/s/809429022100/scratchpad/doc04/` (the v8 variant in `…/doc04-v8/`, the React 19 type check in `…/doc04-r19/`). They are not part of the repository and touch no database or network.

| File | How | Showed |
|---|---|---|
| `node/window-math.ts` + `node/test-window-math.ts` | `node` 24.19.0 | 100k × 36 px rows: the first visible row at 1,000,000 px is 27,777. 28 rows are rendered with overscan 5. Measuring a row above the viewport shifts `scrollTop` by exactly the delta. Binary search equals a linear scan for variable sizes |
| `src/should-fetch-more.ts` + `node/test-should-fetch-more.ts` | `node` | All guard cases. Under a failing server, 1 attempt with the error guard vs 50 attempts in 50 renders without it |
| `src/yield.ts` + `node/test-yield.ts` | `node` (fallback path) | A queued timer runs mid-job with chunking (after ~31k–37k of 300k items), and only at the end without it. Abort works |
| `node/test-json-parse.ts` | `node` | `JSON.parse`: 1.9 MiB ≈ 4 ms, 19.6 MiB ≈ 50 ms, 99.7 MiB ≈ 231 ms (single runs) |
| `src/filter-sort-core.ts` + `node/test-filter-sort.ts` | `node`, `worker_threads` | Correct filter and sort with a tie-breaker. Timings in [§7.1](#71-web-workers). The transferred buffer is detached (`byteLength` 0) after the transfer |
| `src/OrdersVirtualTable.tsx`; `doc04-v8/…v8.tsx`; `doc04-r19/src/t.tsx` | `tsc --strict` with Table 9.3.1; Table 8.21.3; `@types/react` 19.3.3 | All pass. A negative test (bad accessor key, misspelled option) fails as expected, so the types are resolved. `<FlexRender>` passes only with React 19 types |
| `src/VirtualLists.tsx`, `src/ColumnVirtualGrid.tsx` | `tsc --strict` | Pass. `ColumnVirtualGrid` (row + column virtualizers, `isRtl`, spacer cells; described in [§3.5](#35-tanstack-table-v9-and-v8), not reproduced) first failed without `columnVisibilityFeature` (v9 feature gating) |
| `src/OtherLibraries.tsx` | `tsc --strict` | Virtuoso 4.18.26: pass. Earlier revisions of the file also held a react-window 2.5.5 + infinite-loader 2.0.2 example and an AG Grid 37 infinite-row-model example (both pass), described in [§3.3](#33-react-window-v2) and [§3.4](#34-ag-grid) and not reproduced |
| `src/Rendering.tsx`, `router.tsx`, `ErrorBoundaries.tsx`, `useOrdersWorker.ts`, `idb.ts`; `orders.worker.ts` | `tsc --strict` (DOM lib; WebWorker lib for the worker) | Pass. The `lazy` object form type-checks against React Router 7.18.7 |
