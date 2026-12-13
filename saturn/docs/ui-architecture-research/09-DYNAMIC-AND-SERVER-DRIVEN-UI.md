# 09. Dynamic and Server-Driven UI

Status: research, Batch 5. No application code was changed to write this document.
Related docs: [01, registries as a concept and composition](01-UI-ARCHITECTURE-FUNDAMENTALS.md), [02, conditional rendering and lookup maps](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md), [03, where a server-sent layout lives in state](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md), [04, permissions that must still be enforced on the server](04-ROLE-BASED-UI-AND-PERMISSIONS.md), [05, route-level config and menus from config](05-ROUTING-AND-NAVIGATION-ARCHITECTURE.md), [07, schema-driven forms](07-FORMS-AND-INTERACTION-STATES.md), [08, responsive widget sizes](08-RESPONSIVE-AND-ADAPTIVE-UI.md), [10, the cost of rendering many widgets](10-ACCESSIBILITY-AND-RENDERING-PERFORMANCE.md).

Glossary terms follow [RESEARCH_PLAN.md §4](RESEARCH_PLAN.md).

**Verification legend.** **[verified]** means read in a fetched official page or in SATURN source during this batch. **[unverified]** means general knowledge or a claim this batch did not check. Type-checked code is in the scratchpad (see §19); it is not in `apps/web/src`.

---

## Contents

1. Mental model: who decides the shape of the screen
2. Four levels of dynamism
3. Config-driven UI
4. Schema-driven UI and forms
5. Server-driven UI
6. Widget registries and the `hasOwnProperty` guard
7. Feature flags
8. A/B tests and experiments
9. Runtime and remote configuration
10. Security: never trust a component name from the server
11. Validation with Zod at the boundary
12. Versioning
13. An API response that chooses dashboard widgets
14. Comparison tables
15. In SATURN: the dashboard, density and nav config, and the missing flag system
16. Maintainability and when not to do it
17. Pitfalls checklist
18. Sources and verification
19. Type-check record and open questions

---

## 1. Mental model: who decides the shape of the screen

A UI has a fixed part (components written by developers) and a variable part (which components appear, in what order, with what data). "Dynamic" means the variable part is decided at runtime. "Server-driven" means the server is the one deciding it.

```mermaid
flowchart LR
  subgraph Build time
    CODE[Components in the bundle]
    REG[Registry: name to component]
  end
  subgraph Runtime
    CFG[Config: static file or constant]
    API[API response: layout, flags]
    FLAGS[Flags and experiments]
    USER[Session: permissions, role]
  end
  CODE --> REG
  REG --> RENDER[Renderer]
  CFG --> RENDER
  API --> VALIDATE[Validate at the boundary]
  VALIDATE --> RENDER
  FLAGS --> RENDER
  USER --> RENDER
  RENDER --> SCREEN[Screen]
```

Four things meet at the renderer. Only the first two are trusted by default:

1. The **registry** (what components exist). Written by developers, shipped in the bundle.
2. The **config** (static choices). Also in the repo, reviewed like code.
3. The **API response** (what the server says). Data from outside the app. It must be validated.
4. **Flags and the session** (who the person is, what is switched on). Changes per user or per request.

The central rule of this document: **the server may choose among components the client already knows. It may not supply new code, markup or component names the client has never heard of.** Everything below follows from that rule.

---

## 2. Four levels of dynamism

Dynamism is a spectrum. Each step adds flexibility and removes some safety and some debuggability.

| Level | What varies | Who changes it | Example | Risk |
|---|---|---|---|---|
| 0. Fixed | Nothing | Developer, with a deploy | A page that always shows the same cards | None |
| 1. Config-driven | A list in a module (order, visibility) | Developer, with a deploy | Sidebar items from `nav-model.ts` | Low; reviewed like code |
| 2. Data-driven | Values shown inside a fixed component | Server, per request | KPI numbers, order rows | Low; data only |
| 3. Schema-driven | Which fields a form has | Server or config, validated | A form built from a JSON schema | Medium; schema must be checked |
| 4. Server-driven layout | Which components appear, and where | Server, per user or org | A dashboard layout from the API | High; needs registry, validation, versioning |

Most consoles need levels 0 to 2 for almost everything and level 1 or 3 for a few places. Level 4 is justified when many teams or customers need different layouts without a deploy. For a single-operator console like SATURN, level 4 is rarely worth its cost (§16).

---

## 3. Config-driven UI

Config-driven means the list of things to show is a data structure in the code, and the component maps over it. The shape is written in TypeScript, so the compiler checks it.

SATURN's sidebar is a good example (verified in `apps/web/src/layout/nav-model.ts`). The file exports `NAV_SECTIONS: readonly NavSection[]`, each `NavItem` carries a `permission?: string`, and the sidebar filters by the session's permissions. Reports and settings items are examples of this (lines 60 to 78 of that file, verified).

A minimal version of the pattern, in the shape SATURN uses:

```tsx
type IconKey = "home" | "orders" | "settings";

interface NavItem {
  readonly labelKey: string;
  readonly to: string;
  readonly icon: IconKey;
  /** Optional: the item is shown only to people with this permission. */
  readonly permission?: string;
}

const ITEMS: readonly NavItem[] = [
  { labelKey: "nav.home", to: "/", icon: "home" },
  { labelKey: "nav.orders", to: "/orders", icon: "orders", permission: "orders:read" },
  { labelKey: "nav.settings", to: "/settings", icon: "settings", permission: "settings:write" },
];

/** Filters config by permission. The server still enforces every request. */
export function visibleItems(granted: ReadonlySet<string>): readonly NavItem[] {
  return ITEMS.filter((item) => item.permission === undefined || granted.has(item.permission));
}
```

Why this is good:

- **Reviewable.** A change to what is shown is a diff, reviewed, tested and deployed like any code.
- **Typed.** `icon` is a closed union; a typo fails `tsc`.
- **Testable.** `visibleItems` is a pure function. SATURN has `lib/nav-visibility.test.ts` for the same idea (verified by the RESEARCH_PLAN §1 table).

Limits:

- A config is still fixed at build time. It cannot differ by organization without code paths for each.
- Config grows. Keep configs flat and data-only. Put behaviour in components, not in config.
- A config that stores React components directly (`component: OrdersTable`) is fine for build-time config, but it cannot be serialised. Store a key and look up the component (§6).

---

## 4. Schema-driven UI and forms

Schema-driven UI takes a description of fields (type, label, validation, options) and generates the form or table. The schema can be written in code, stored in a database, or sent by the API.

A schema describes **data and constraints**, not presentation. A field entry says "this is an email, required, max 120 characters." The renderer decides how to draw an email input.

```tsx
type FieldSchema =
  | { readonly kind: "text"; readonly name: string; readonly label: string; readonly required?: boolean; readonly maxLength?: number }
  | { readonly kind: "select"; readonly name: string; readonly label: string; readonly options: readonly string[] };

export function fieldValueOk(field: FieldSchema, value: string): boolean {
  if (field.kind === "text") {
    if (field.required === true && value.trim() === "") return false;
    if (field.maxLength !== undefined && value.length > field.maxLength) return false;
    return true;
  }
  return field.options.includes(value);
}
```

Notes:

- The `kind` union is closed. A `switch` over it with a `never` check guards against a new kind that the renderer forgot (doc [02](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md) shows the lookup-map form).
- Validation is the same function on the client and the server, or the server repeats it. The client check is for responsiveness; the server check is for safety.
- Form libraries (React Hook Form with a resolver, Formik with a schema) and Zod can drive schema-based forms. Doc [07](07-FORMS-AND-INTERACTION-STATES.md) covers the form side. SATURN forms are hand-written controlled inputs with `validateOrderDraft` (verified in doc 07 §15), not schema-driven.

Schema-driven forms are worth it when many forms share one shape (for example, a custom-fields feature where each customer defines fields). They are rarely worth it for a handful of fixed forms, because the generic renderer becomes harder to style and to make accessible than the hand-written forms.

---

## 5. Server-driven UI

Server-driven UI (SDUI) means the server sends a description of the screen (which components, in what order, with what props), and the client renders it. Mobile apps made this familiar, because a change could ship without a store release.

A typical SDUI response:

```json
{
  "schemaVersion": 1,
  "layout": [
    { "type": "kpi-row", "props": { "period": "today" } },
    { "type": "attention-list", "props": { "limit": 5 } },
    { "type": "sales-chart", "props": { "range": "7d" } }
  ]
}
```

What makes SDUI different from an ordinary API:

| Ordinary API | Server-driven UI |
|---|---|
| Returns data (numbers, rows) | Returns structure (which widgets, in what order) and data |
| Client decides layout | Server decides layout |
| Breaking change: field renamed | Breaking change: widget type unknown to an old client |
| Testing: data shape | Testing: every layout the server can produce |

The benefits claimed for SDUI are faster change without a deploy, and per-customer or per-role screens from one backend. The costs are real and often under-estimated:

1. **Every layout the server can produce must render.** Test surface grows with the combinations.
2. **Old clients meet new types.** Clients ship on their own schedule; the server must send only types each client understands (§12).
3. **Debugging is harder.** A bug may be in the server's layout, the registry, or the widget.
4. **Accessibility and performance are the server's problem too.** The server can send ten widgets with heavy queries; the client has no control unless it enforces limits.
5. **Security surface.** Anything the server can name, it can make the client do. Treat it as input (§10).

A middle path many teams take: the **client keeps the layout** (fixed, in code) and the **server chooses which optional widgets are on and their parameters** (the "limit" or "range" above). This keeps most of the benefit with a small registry.

---

## 6. Widget registries and the `hasOwnProperty` guard

A widget registry is a map from a **key** (a string the config or server sends) to a **component**. The renderer looks up the key and renders the component. Unknown keys are skipped, logged, or rendered as a fallback.

```tsx
import type { ComponentType } from "react";

interface KpiRowProps {
  readonly period: "today" | "7d" | "30d";
}
interface AttentionListProps {
  readonly limit: number;
}

// Only the keys in this object exist as widgets. The server cannot add one.
const REGISTRY = {
  "kpi-row": (props: KpiRowProps) => <div>KPIs for {props.period}</div>,
  "attention-list": (props: AttentionListProps) => <ul data-limit={props.limit} />,
} satisfies Record<string, ComponentType<never>>;

export type WidgetKey = keyof typeof REGISTRY;

export function lookupWidget(key: string): ComponentType<never> | undefined {
  // The guard: only own properties count. Without it, "constructor",
  // "toString" and "__proto__" are found on Object.prototype and returned.
  if (!Object.prototype.hasOwnProperty.call(REGISTRY, key)) {
    return undefined;
  }
  return REGISTRY[key as WidgetKey];
}
```

Why the guard matters: a plain object is a dictionary with a prototype chain. `REGISTRY["constructor"]` is `Object`, not `undefined`. If a server sends `"constructor"` and the renderer treats any truthy value as a component, the result is a wrong render or an error. `Object.prototype.hasOwnProperty.call(obj, key)` checks only the object's own keys. `Object.hasOwn(obj, key)` does the same and is available in ES2022 (SATURN's `tsconfig.base.json` targets `ES2023` lib, so `Object.hasOwn` type-checks; the snippet uses the older form for clarity).

Two alternatives to the guard that avoid the prototype entirely:

- Use a `Map<string, ComponentType>`. `map.get("constructor")` returns `undefined`.
- Build the registry with `Object.create(null)`. Its prototype is `null`, so there is nothing to walk. TypeScript typing needs care.

Pick one and use it everywhere. The rule to enforce in code review: **no lookup of a server-supplied key on a plain object without a guard.**

Rendering a looked-up component, with a fallback:

```tsx
import type { ReactElement } from "react";

interface WidgetSpec {
  readonly type: string;
  readonly props: Record<string, unknown>;
}

// The props are not checked here. That is §11's job: validate before this point.
export function renderWidget(spec: WidgetSpec): ReactElement | null {
  const Component = lookupWidget(spec.type);
  if (Component === undefined) {
    return null; // unknown key: render nothing, and log once in a real app
  }
  const Typed = Component as ComponentType<Record<string, unknown>>;
  return <Typed {...spec.props} />;
}
```

Notes:

- The cast to `ComponentType<Record<string, unknown>>` is a lie unless props were validated. This is the reason §11 comes before rendering in a real system. The cast is kept small and local on purpose.
- Returning `null` for an unknown type hides a widget the person might need. Log it; in production, a visible "unavailable" tile is kinder than silence.

---

## 7. Feature flags

A feature flag is a value that switches a feature on or off without a deploy. Flags serve three purposes: releasing unfinished code safely (dark launch), gradual rollouts (1%, then 10%), and kill switches (turn off a broken feature now).

Types of flag, which decide how long they live:

| Type | Lives | Example | Clean-up |
|---|---|---|---|
| Release | Days to weeks | New order screen | Remove the flag after full rollout |
| Experiment | Days to weeks | Two checkout copies | Remove after the decision |
| Ops (kill switch) | Permanent | Disable outbound sync | Keep, documented |
| Permission | Permanent | Beta features for one org | Better as permissions (doc [04](04-ROLE-BASED-UI-AND-PERMISSIONS.md)) |

Practical rules:

- **Name flags for what they enable**, not the ticket: `orders.newEditor`, not `JIRA-123`.
- **Read flags in one place.** A hook such as `useFlag("orders.newEditor")` is easier to audit than `if (window.someFlag)` in twenty files.
- **Remove flags.** Each flag doubles the paths to test. Set a removal date when it is created.
- **Default to off in the code** when the flag service is unreachable. A feature that must be on for safety (for example a security check) must not depend on a flag.
- **Flags are not authorization.** A flag can hide a screen; the permission check and the server still decide who can act. See [04](04-ROLE-BASED-UI-AND-PERMISSIONS.md) §UI gating.

A minimal in-code flag reader, which a team could start with before adopting a service:

```tsx
export type FlagName = "orders.newEditor" | "dashboard.salesChart";

// Defaults are in the code and reviewed like any other change.
const DEFAULTS: Readonly<Record<FlagName, boolean>> = {
  "orders.newEditor": false,
  "dashboard.salesChart": true,
};

/** Merge server or local overrides over the defaults. Unknown names are ignored. */
export function resolveFlags(overrides: Partial<Record<FlagName, boolean>>): Readonly<Record<FlagName, boolean>> {
  const result: Record<FlagName, boolean> = { ...DEFAULTS };
  for (const name of Object.keys(DEFAULTS) as FlagName[]) {
    const value = overrides[name];
    if (typeof value === "boolean") {
      result[name] = value;
    }
  }
  return result;
}
```

Two details: the defaults object is the source of truth for the names (a typo in an override is ignored), and `typeof value === "boolean"` rejects strings such as `"false"` from a bad response.

---

## 8. A/B tests and experiments

An experiment assigns each person to a variant (control, treatment A, treatment B) and compares a measured outcome. The UI part is simple: render the variant. The hard parts are the rest:

- **Stable assignment.** The same person must see the same variant on every visit. Store the assignment (cookie, account) or derive it from a stable id with a hash.
- **Exposure logging.** Record when the variant was shown, not when it was assigned, or the analysis counts people who never saw the change.
- **Sample size and duration.** A test with too few people or too short a time gives a random answer. Decide these before starting.
- **No contamination.** A person in control must not see treatment through another path (a shared widget, a cached response).
- **Ethics and fairness for an operator console.** Experiments on staff tools (which layout a team member sees) are different from experiments on customers. Agree the rule before starting.

In the UI, keep the variant switch in one component:

```tsx
import type { ReactElement } from "react";

export type Variant = "control" | "treatment";

interface ExperimentProps {
  readonly variant: Variant;
  readonly control: () => ReactElement;
  readonly treatment: () => ReactElement;
}

/** Renders the assigned variant. Exposure logging belongs at this point. */
export function Experiment({ variant, control, treatment }: ExperimentProps): ReactElement {
  return variant === "treatment" ? treatment() : control();
}
```

The function props make both variants available to the type checker. Logging an exposure in a `useEffect` here fires once per mount; in React 18 StrictMode, effects run twice in development, so the log would duplicate in dev. Guard it with a ref or log on the server.

For a single-operator console, A/B tests rarely pay back their cost. Ask the owner first (§19).

---

## 9. Runtime and remote configuration

Remote config is a set of values (text, numbers, flags, limits) that the app fetches at runtime. It is a superset of flags: a flag is a boolean in the config.

Common shapes:

| Pattern | Where values come from | When fetched | Caching |
|---|---|---|---|
| Build-time config | The bundle (`import.meta.env`) | Build | Forever for that build |
| Static remote JSON | A CDN file | Load, then periodically | HTTP cache headers |
| API config | An endpoint per session | Login, or with the session | React Query (see [03](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md)) |
| Streamed updates | A push channel | On change | In memory |

For a SPA that already uses TanStack Query for server state, an API config endpoint is the least new machinery. Treat it as server state: a query key, a stale time, and a default while loading. The default must be safe, because the first render happens before the response.

Rules for runtime config:

- **Fail safe.** If the config request fails, use the defaults in the code (§7). Do not show a blank screen.
- **Version it** (§12) so a client can ignore a config it cannot read.
- **Do not put secrets in it.** Anything sent to the browser can be read by the person using it. Keys that must stay private belong on the server.
- **Cache with care.** A long cache makes a kill switch slow to take effect. Choose the stale time from the worst case you accept.

---

## 10. Security: never trust a component name from the server

This section is the most important one in the document.

A server response that says `{ "type": "delete-everything" }` must never make the client do anything unless the client has an entry for that name. That sounds obvious, but three bugs commonly appear in systems that grew this way:

1. **Dynamic lookup without a guard.** `components[type]` with a plain object finds `constructor` or `toString` (see §6). Fix: `hasOwnProperty`, or a `Map`.
2. **Dynamic import from a server string.** `import(\`./widgets/${name}.tsx\`)` with a name from the response lets the server request any module the bundler included. Fix: a closed map of import functions, keyed by name, with no path built from the response.
3. **HTML or markup from the server rendered as HTML.** `dangerouslySetInnerHTML` with server content is an XSS route. Fix: never render server strings as HTML; if rich text is needed, sanitise with a vetted library and restrict the tags.

What the client must never do with server data:

- Use a value as a URL scheme without checking it (`javascript:` links). Allow only `https:` and relative paths, or check against a list.
- Use a value as a CSS property name or as a style string.
- Use a value as a route to navigate to without checking it is a known route.
- Use a server "permission" or "feature enabled" value as a security decision. It is a display hint. The server enforces the real check on every request (see [04](04-ROLE-BASED-UI-AND-PERMISSIONS.md)).

Defence in depth for a layout response:

```mermaid
flowchart TD
  R[Response JSON] --> P[Parse as unknown]
  P --> Z{Zod schema ok?}
  Z -->|no| D1[Use default layout, log]
  Z -->|yes| K{Registry has type? hasOwn}
  K -->|no| D2[Skip widget, log]
  K -->|yes| L[Limit count, clamp numbers]
  L --> RENDER[Render widget with validated props]
```

Each arrow is a place a bug can be stopped. Skipping any one of them is a known way to ship a broken screen or a hole.

---

## 11. Validation with Zod at the boundary

Zod describes a schema once and gives a TypeScript type (`z.infer`) and a runtime check (`safeParse`). The rule: **parse at the boundary, then trust the type inside.** Data from the network arrives as `unknown`; it becomes typed only after parsing.

Zod in this repository: `packages/contracts/package.json` lists `zod` `^4.6.7` (verified). `apps/web/package.json` does not list Zod (verified by search). The web app therefore cannot import Zod directly without a change to its dependencies; an owner decision is needed before using it in the console (§19).

A layout schema, written for Zod 4's API:

```tsx
import { z } from "zod";

const KpiRow = z.object({
  type: z.literal("kpi-row"),
  props: z.object({
    period: z.enum(["today", "7d", "30d"]),
  }),
});

const AttentionList = z.object({
  type: z.literal("attention-list"),
  props: z.object({
    limit: z.number().int().min(1).max(20),
  }),
});

export const WidgetSpecSchema = z.discriminatedUnion("type", [KpiRow, AttentionList]);

export const LayoutResponseSchema = z.object({
  schemaVersion: z.literal(1),
  layout: z.array(WidgetSpecSchema).max(12),
});

export type LayoutResponse = z.infer<typeof LayoutResponseSchema>;

export function parseLayout(raw: unknown): LayoutResponse | null {
  const result = LayoutResponseSchema.safeParse(raw);
  return result.success ? result.data : null;
}
```

Points to check:

- `safeParse` returns a result object. Using `parse` throws, which needs a try/catch at each call site. `safeParse` is the better default at a network boundary.
- `discriminatedUnion` picks the branch from `type`, so an unknown `type` fails with a clear error instead of matching the wrong shape.
- `.max(12)` and `.max(20)` are limits on the server's power. A compromised or buggy response cannot make the page render 10,000 widgets.
- Zod strips unknown keys from objects by default. That keeps extra fields the server adds from reaching components. Use strict parsing when unknown fields should be an error.
- Zod validates shape and simple constraints. It does not know which widgets exist in the bundle. The registry lookup (§6) does that check, and it is a separate step.

Zod checks are not authorization. A valid response may still ask for data the person may not see. The API enforces that.

---

## 12. Versioning

A server-driven or config-driven contract changes over time. Old clients (a tab left open, a cached bundle) will meet new responses, and new clients will meet old responses during a rollout.

Rules that hold up:

1. **Put a version in every contract.** `schemaVersion: 1` in §5 and §11. The client reads it first.
2. **Make changes additive.** Adding an optional field or a new widget type is safe if old clients skip what they do not know. Renaming or removing a type is breaking.
3. **Skip what you do not understand.** An unknown widget type renders nothing (or a placeholder), not an error page. Test this path on purpose.
4. **Serve a version the client knows.** The server can choose layout version 1 for old clients and 2 for new ones, based on a client-sent version or a feature flag.
5. **Retire versions on a schedule.** Keep old versions until the oldest supported client is gone. Record the date.
6. **Keep the registry and the server in step.** Adding a widget on the server without a client that can render it is a release bug.

For SATURN, the contract is one team, one deploy, and one browser tab at a time, so the risk is lower than for a mobile app. Still, a stale tab after a deploy is common in consoles. Rule 3 (skip the unknown) is the one to implement first.

---

## 13. An API response that chooses dashboard widgets

Worked example: the server decides which dashboard widgets a user sees and how many attention items each shows. The client keeps the widget implementations and the page structure.

Server side (illustration; not SATURN's API):

```json
{
  "schemaVersion": 1,
  "widgets": [
    { "type": "kpi-row", "props": { "period": "today" } },
    { "type": "attention-list", "props": { "limit": 5 } }
  ]
}
```

Client side:

```tsx
import { useQuery } from "@tanstack/react-query";
import type { ComponentType } from "react";

interface Spec {
  readonly type: string;
  readonly props: Record<string, unknown>;
}

const WIDGETS: Readonly<Record<string, ComponentType<{ period?: string; limit?: number }>>> = {
  "kpi-row": (props) => <section data-period={props.period} />,
  "attention-list": (props) => <ul data-limit={props.limit} />,
};

function isSpec(value: unknown): value is Spec {
  return typeof value === "object" && value !== null && "type" in value && "props" in value;
}

async function fetchLayout(): Promise<Spec[]> {
  const response = await fetch("/v1/dashboard/layout", { credentials: "include" });
  if (!response.ok) throw new Error(`layout ${response.status}`);
  const body: unknown = await response.json();
  // Real code: use the Zod parser from §11 here. This is a minimal stand-in.
  if (typeof body !== "object" || body === null || !("widgets" in body)) return [];
  const list: unknown = (body as { widgets: unknown }).widgets;
  return Array.isArray(list) ? list.filter(isSpec) : [];
}

export function ServerChosenDashboard(): JSX.Element {
  const layout = useQuery({ queryKey: ["dashboard", "layout"], queryFn: fetchLayout, staleTime: 5 * 60_000 });
  if (layout.isPending) return <p>Loading</p>;
  if (layout.isError) return <p role="alert">Layout unavailable</p>;
  return (
    <>
      {layout.data.map((spec, index) => {
        const Widget = Object.prototype.hasOwnProperty.call(WIDGETS, spec.type)
          ? WIDGETS[spec.type]
          : undefined;
        if (Widget === undefined) return null;
        return <Widget key={`${spec.type}-${index}`} {...(spec.props as { period?: string; limit?: number })} />;
      })}
    </>
  );
}
```

Points to notice:

- The `key` combines the type and the index. Using the index alone can reuse state across different widgets when the layout reorders. A stable id from the server is better when one exists.
- `staleTime` decides how often the layout is refetched. A layout rarely changes; five minutes is a reasonable default. Data inside the widgets refreshes on its own queries.
- The `as` cast on props is the trust gap. It is closed by §11, which must run in `fetchLayout`. This snippet is a sketch of the shape, not a safe implementation.
- The loading and error states are the ones from doc [03](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md). A layout failure must not block the whole page; here it replaces the dashboard, and a production version should keep the default dashboard.

---

## 14. Comparison tables

### 14.1 Dynamism mechanisms

| Mechanism | Changed by | Needs deploy | Trust level | Good for |
|---|---|---|---|---|
| Constant config (`nav-model.ts`) | Developer | Yes | Trusted | Menus, fixed options |
| Schema in code | Developer | Yes | Trusted | Form definitions |
| Feature flag (boolean) | Operator, rule | No | Trusted if read from our service | Releases, kill switches |
| Remote config | Operator | No | Validate | Limits, copy, thresholds |
| API layout | Server rules | No | Validate and registry-check | Per-user dashboards |
| Server HTML or markup | Server | No | Do not | Avoid |

### 14.2 Registry designs

| Design | Lookup safety | Typing | Size | Notes |
|---|---|---|---|---|
| Plain object with `hasOwnProperty` guard | Good with the guard | Good with `satisfies` | Small | Most readable |
| `Map<string, Component>` | Built in | Good | Small | No prototype issue |
| `Object.create(null)` dictionary | Built in | Awkward | Small | Less common in review |
| `switch` on a union | Compile-time exhaustive | Excellent | Grows with cases | Best when the set is closed in code |
| Dynamic `import()` by name | Dangerous with server names | Weak | Code-split | Avoid with server input |

### 14.3 Validation tools

| Tool | Where | Runtime check | Notes |
|---|---|---|---|
| Zod | `packages/contracts` (verified) | Yes | Schema gives the type |
| Hand-written guards (`isSpec`) | Anywhere | Yes | Weak; no detail on failure |
| TypeScript types alone | Compile time | No | Trust the network = bug |

---

## 15. In SATURN

Files read: `apps/web/src/pages/dashboard/DashboardPage.tsx`, `apps/web/src/pages/dashboard/NeedsYouNow.tsx` (for `SetupChecklist`), `apps/web/src/pages/dashboard/TodayPanel.tsx`, `apps/web/src/pages/dashboard/SalesOverview.tsx`, `apps/web/src/layout/nav-model.ts`, `apps/web/src/lib/ui-prefs/density.ts`, `packages/contracts/package.json`.

### 15.1 The dashboard is composed in code, with permission checks

`DashboardPage.tsx` (verified) is a fixed composition. The page reads four permissions from the session (`orders:write`, `settings:write`, `orders:read`, `reports:read`) and renders these, in order:

1. `SetupChecklist` if `settings:write`.
2. `TodayPanel` if `orders:read`.
3. `NeedsYouNow` if `orders:read`.
4. `SalesOverview` if `reports:read`, given `canSeeOrders` as a prop.
5. `DashboardKpis`, always, with `withoutQueues` set when orders are readable.
6. `AttentionPanel` if `orders:read`, with its own query state and retry.

The openExceptions query is disabled (`enabled: canReadOrders`), so a person without the permission does not cause a 403 (verified). This is a clean example of level 0 to 2 dynamism: the layout is fixed, the content is permission-gated, and the data is server state.

What this is not: a server-driven layout. The order of widgets, and their presence, is decided by code plus the session, not by an API response. Each widget fetches its own data with its own query key (`["attention"]`, `["setup-checklist"]`, `["exceptions", "open"]`, verified).

### 15.2 Widgets are hand-written, with no registry

There is no widget registry in `apps/web/src`. A search for `registry`, `hasOwnProperty` and `Object.hasOwn` found no matches relevant to widgets (checked by grep in this batch). That is correct for the current scale: five or six fixed widgets, each with its own permission and state. A registry would add an indirection without a second source of layout to serve.

Widget-level rough edges worth fixing in Phase B, not here: each widget has its own loading and error text (translated via `pages/dashboard/i18n.ts`), so the dashboard's loading state is not uniform. Doc [03](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md) lists the state names to unify.

### 15.3 Density is a preference, not a layout change

`lib/ui-prefs/density.ts` (verified) stores `"comfortable"` or `"compact"` and writes `data-density` on `<html>`. This is level 0 dynamism in the sense of the user's own preference: it changes CSS, not the set of components. It shows the right pattern for a preference: a single attribute, read by CSS, with an external store (`useSyncExternalStore`) for components that need to know. Doc [08](08-RESPONSIVE-AND-ADAPTIVE-UI.md) §13 covers it in detail.

### 15.4 Navigation is static config

`nav-model.ts` (verified) is a typed constant (`NAV_SECTIONS: readonly NavSection[]`). Each `NavItem` has a `labelKey`, `to`, an icon key (`NavIconKey`, a closed union) and an optional `permission`. The sidebar filters by permission. This is level 1: config-driven, reviewed like code, and tested through `lib/nav-visibility.test.ts` (verified by the RESEARCH_PLAN §1 table).

Two checks for Phase B:

- The `permission` strings are typed as `string`, not as a union of known permissions. A typo would silently hide an item. A union of the permission names in `packages/domain` would catch it at compile time (open question, §19).
- The config holds label keys, which is the right choice for bilingual text.

### 15.5 No flag system

A search of `apps/web/src` for `feature flag`, `featureFlag`, `useFlag`, `LaunchDarkly`, `PostHog`, `GrowthBook` and similar names found nothing (verified by grep in this batch). There is no flag service, no flag reader, and no experiment code. Features are switched on by shipping them, or by permission (`permission` in `NavItem`, `permissions` in the session).

This is consistent with a single-operator console. It has a cost: a risky release cannot be turned off without a deploy, and a rollout to one organization needs a code path. The alternatives in §7 are the options. Permissions per organization already exist in the platform (see [04](04-ROLE-BASED-UI-AND-PERMISSIONS.md) and the CLAUDE.md RBAC notes), so a "beta for this org" feature could use a permission rather than a new flag system.

### 15.6 Schema validation at the boundary

`packages/contracts` depends on Zod `^4.6.7` (verified in `packages/contracts/package.json`). The web app does not list Zod (verified). Responses from `lib/api` are typed in TypeScript but not validated at runtime in the files read (for example the dashboard queries pass the typed result straight to components). For the existing fixed endpoints this is acceptable: the server is the same codebase and the types come from the shared contract. It would not be acceptable for a server-chosen layout (§10, §11).

### 15.7 What to take into Phase B

1. Keep the dashboard composed in code. Server-driven layout is not justified for one operator.
2. If per-org dashboards are wanted, add a small, closed set of optional widgets chosen by a config keyed on permissions or an org setting, before any server-chosen layout.
3. Add one flag reader only when a release needs a kill switch. Start with defaults in code (§7).
4. Type the permission names as a union from `packages/domain`.
5. Unify the loading and error states of dashboard widgets.

---

## 16. Maintainability and when not to do it

Dynamic UI moves complexity from the code you can read to data you cannot see. Before adding any level above 1, answer:

- **Who changes it, and how do they test it?** If the answer is "an operator in a web form," the team needs a preview, a diff, and a rollback. Most consoles do not have these.
- **How many combinations exist?** Five widgets with three variants each give dozens of screens. Test the ones that matter, and automate the rest.
- **What happens on failure?** The default screen must work when the config or layout is missing.
- **Who debugs it?** A layout bug is a server data bug, a registry bug, or a widget bug. Logs must say which.
- **Is it a feature or a preference?** A preference (density, language) belongs on the client. A product decision belongs in config. A per-customer layout belongs on the server only when there are many customers.

Signs that dynamism has gone too far: a configuration file longer than the components it configures; a bug that only appears for one stored layout; nobody remembers what `type: "legacy-panel"` means.

---

## 17. Pitfalls checklist

- [ ] A server-sent string used as a component name without a guard.
- [ ] A plain object lookup that finds `constructor` or `toString` (use `hasOwnProperty.call` or `Map`).
- [ ] Dynamic `import()` built from a server string.
- [ ] Server markup rendered as HTML without sanitising.
- [ ] A server flag or permission treated as the security check.
- [ ] Responses cast to a type (`as Layout`) without parsing.
- [ ] No limits on counts or numbers from the server (widget count, `limit`).
- [ ] Unknown widget types throwing an error instead of being skipped.
- [ ] No version field in the contract.
- [ ] Flags that never get removed; each doubles the test paths.
- [ ] A flag that controls a safety check.
- [ ] Experiments without stable assignment or exposure logging.
- [ ] Remote config with no default, so the first render is blank.
- [ ] Secrets sent to the browser inside config.
- [ ] Keys built from array indexes when the list reorders.

---

## 18. Sources and verification

| Source | URL | Used for | Status |
|---|---|---|---|
| Zod documentation | https://zod.dev | `safeParse`, `discriminatedUnion`, `z.infer` | Not fetched in this batch. The API names used in §11 are from general knowledge of Zod 4 and are **[unverified]** until the type check in §19 passes. |
| MDN, `Object.hasOwn` and `hasOwnProperty` | https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Object/hasOwn | Guard in §6 | Not fetched. **[unverified]** description; the guard is standard JavaScript. |
| React docs, Keeping components pure and keys | https://react.dev/learn/rendering-lists | `key` guidance in §13 | Not fetched in this batch. **[unverified]**. |

The batch fetch budget (four pages, see RESEARCH_PLAN and the budget note in PROGRESS) was used for doc 08 and doc 10 material. Doc 09 uses no fetched page. Its claims about security and architecture are reasoned, and its API claims are checked by the type check in §19, not by a fetched page.

Unverified claims in this document:

- Zod 4 API names and behaviour (`safeParse`, `discriminatedUnion`, unknown-key stripping).
- `Object.hasOwn` availability in the target browsers (§6). The type lib includes it; browser support was not checked.
- The claim that SATURN's API responses are not runtime-validated, based on the files read (§15.6). A wider search of `lib/api` was not done.

---

## 19. Type-check record and open questions

Type-check: code blocks marked TypeScript or TSX in this document were written to the scratchpad folder `/private/tmp/claude-502/s/616130458840/scratchpad/doc08-10/` and checked with `tsc --noEmit` using SATURN's strict options from `saturn/tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax`, `isolatedModules`. The result is reported in the handback message.

Blocks that are fragments (for example the `JSX.Element` return types, which need React's global JSX namespace) are included with the React types available. A block that could not be made to compile is named in the report, not hidden.

Open questions for the owner:

1. Is a server-chosen dashboard layout wanted (per organization, or per person), or is a fixed layout with a few optional widgets enough?
2. Is a feature flag system wanted for releases and kill switches? If yes, which service, or is an in-code reader enough?
3. Should `apps/web` depend on Zod for response validation, or should the contract types be validated another way?
4. Should permission names be typed as a union from `packages/domain`?
5. Are A/B tests on staff screens wanted at all? The likely answer is no.
