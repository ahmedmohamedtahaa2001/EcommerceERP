# 04. Role-Based UI and Permissions

> Status: Phase A research (no application code changed). Owner: UI architecture research, Batch 3.
> Scope: how the UI decides which controls a person may see and use, and how the server makes the final decision.
> Related: [01 UI Architecture Fundamentals](01-UI-ARCHITECTURE-FUNDAMENTALS.md) (the what/when/where/who decision model), [03 UI State Management and State Machines](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md) (the unauthorized and forbidden UI states, sections 1.1 and 2.1 there), [02 Conditional Rendering and Visibility](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md) (mount vs hide techniques).
> Not repeated here: the decision model, the state catalogue, and the rendering techniques. Read those first.

## Contents

0. Frontend visibility is not authorization
1. Authentication vs authorization
2. Access-control models: RBAC, ABAC, ReBAC
3. Levels of check: permission, role, feature, resource, organization
4. Multi-tenant UI
5. Role matrix (SATURN roles, which UI each one sees)
6. Hide vs disable-with-reason
7. Unauthorized (401) vs forbidden (403)
8. Stale permissions and clearing caches on user switch
9. Backend enforcement: Fastify preHandler, ownership check, Postgres RLS
10. In SATURN (file:line)
11. Pitfalls
12. Phase B recommendations (ranked)
13. Sources
14. Unverified claims and open questions

---

## 0. Frontend visibility is not authorization

This is the most important rule in this document. Everything the UI does with permissions (hiding a menu, disabling a button, skipping a route) is a convenience for the person using the screen. It is never the thing that stops them from doing something.

OWASP's Authorization Cheat Sheet says the same thing in its own words: client-side checks "should never be the decisive factor in granting or denying access to a resource", and access control checks "must be performed server-side, at the gateway, or using serverless functions" (OWASP, fetched for this doc; see section 13).

Anyone signed in can bypass the UI. The paths are below. None of them needs a hacker's tools; a browser's developer console is enough for the first three.

| Bypass | What happens | Why the UI cannot stop it |
| --- | --- | --- |
| **Direct API call** | The person copies the bearer token from `localStorage` (`saturn.session`, see `lib/auth/store.ts:20`) and calls `/v1/orders/:id/transition` with `curl`. | The UI never runs for this request. Only the server can refuse it. |
| **Edited JavaScript** | The person changes the bundle in DevTools, or patches `session.user.permissions` in memory, so `canWrite` becomes `true`. | The client code is the attacker's copy. Every check written in it can be changed. |
| **Replayed request** | The person captures a legitimate `POST` (for example a cancel) and sends it again later, or after their role was reduced. | A request carries no proof that the role is still current unless the server looks it up each time. |
| **Insecure direct object reference (IDOR)** | The person changes an ID in the URL or body (`/v1/orders/<other-tenant-order-id>`) and the server returns data that belongs to another organization or another branch. | The UI only ever shows IDs the person was allowed to see. The attacker chooses the ID. |
| **Stale UI** | A role was removed an hour ago, but the open tab still shows the buttons. | The UI is behind the truth. The server must answer with the current role, not the cached one. |

Consequences for SATURN and for any screen built from here:

1. Every mutating route must check its permission on the server. In SATURN the route-level `requirePermission(...)` calls do this (see section 9).
2. Every read of a specific record must check that the record belongs to the caller's organization, not only that the caller has the permission in general. (OWASP: "Type-level access is not object-level access.")
3. Database rows must be protected too. Postgres row-level security (RLS) is the last line when an application query forgets a filter.
4. The UI may still hide or disable controls. That is good design: it avoids showing a person a button that will fail. But when the UI and the server disagree, the server wins, and the UI should recover (show the forbidden state, section 7).
5. A test that proves a button is hidden is a UI test. It proves nothing about security. The security test is an API test that calls the route as a lower-privileged user and expects `403`.

Current SATURN state, in one line: the API checks permissions on the routes we read (for example `orders/routes.ts` puts `preHandler: requirePermission(...)` on the routes it reads; a full route-by-route audit was not done, see section 14), and the console hides items with the same permission strings. The two lists are maintained separately, so they can drift. Section 10 lists the places where they already differ.

---

## 1. Authentication vs authorization

| Question | Name | Typical HTTP answer | Who decides | SATURN example |
| --- | --- | --- | --- | --- |
| Who are you? | **Authentication (AuthN)** | `401 Unauthorized` (misnamed: it means "not authenticated") | Identity layer (login, token, session) | `POST /v1/auth/login` returns a token; `GET /v1/auth/me` checks it at boot (`lib/auth/store.ts:91-108`) |
| What may you do? | **Authorization (AuthZ)** | `403 Forbidden` (authenticated, not allowed) | Policy layer (roles, permissions, ownership) | `requirePermission(requestAuth, "orders:write")` on `POST /v1/orders/:id/transition` |

Key points:

- AuthN happens once per session (or per token). AuthZ happens on every request and every object. Mixing them up leads to a classic bug: a valid session is treated as proof of permission.
- The UI needs both answers, but for different reasons. AuthN decides whether to show the sign-in page. AuthZ decides which controls to show and which states (forbidden, disabled, hidden) to render.
- A 401 means "sign in again". A 403 means "ask someone who can grant it". Showing a 403 as a generic error with a Retry button is the most common UX mistake (section 7).

Terms used in this document (from the research glossary): a **permission** is an action string such as `orders:write`. A **role** is a named set of permissions. **UI gating** is what we choose to show; it is never authorization.

---

## 2. Access-control models: RBAC, ABAC, ReBAC

### 2.1 RBAC (role-based access control)

Users get roles; roles carry permissions. Checking is a set lookup: "does this user's role set include `orders:write`?"

- SATURN uses RBAC. The permission list is `PERMISSIONS` and the role list is `ROLES` in `packages/domain/src/rbac.ts:1-41`. Each role maps to a fixed set in `ROLE_PERMISSIONS` (`rbac.ts:44-117`). The helpers `permissionsFor`, `can` and `isRole` are at `rbac.ts:133-147`.
- Strength: simple, cheap to check, easy to explain to an owner ("a warehouse person can move stock").
- Weakness: "role explosion". Every special case (only this branch, only this supplier) adds a role.

### 2.2 ABAC (attribute-based access control)

NIST SP 800-162 defines ABAC as "a logical access control methodology" in which authorization for an operation is decided by evaluating attributes of the **subject** (the person), the **object** (the resource), the **operation** (the action), and sometimes **environment** conditions (time, network, device) against policies (NIST SP 800-162, fetched; section 13).

Example in shopping terms: "a support agent may edit a customer's address if the customer's organization equals the agent's organization and the order status is not `shipped`". That is three attributes plus a status, not a role.

ABAC is what you need when the same role must behave differently by branch, region, order status or amount. SATURN does not use ABAC today. Its nearest ideas are the order state rule (`packages/domain/src/order-state-machine.ts`, which decides which transitions exist) and the rule that order items change only while `pending` or `on_hold` (sync section of the root `CLAUDE.md`). Those are domain rules enforced by the server, not policy evaluation.

### 2.3 ReBAC (relationship-based access control)

Access follows a graph of relationships: "user U is a member of team T, which owns folder F, so U can read F". Google Zanzibar-style systems are the well-known example. This is not used in SATURN. It matters for multi-tenant products that share objects across organizations (not SATURN's case today, because each order belongs to one organization). (ReBAC: general background, not fetched; see section 14.)

### 2.4 Which model for which screen

| Screen question | Model that fits |
| --- | --- |
| Can this person open Orders at all? | RBAC permission (`orders:read`) |
| Can this person press "Validate"? | RBAC permission (`orders:write`) plus order state (domain rule) |
| Can this person see margin on this order? | RBAC permission (`finance:read`) |
| Can this agent touch this customer, who belongs to another branch? | ABAC or a scoped RBAC (later); today, organization membership (RLS) |

---

## 3. Levels of check

Five levels. A screen usually needs more than one. Name the level in code comments and tests so reviewers know which question is being answered.

| Level | Question | Example | Where checked (SATURN) |
| --- | --- | --- | --- |
| **Permission** | Does the caller hold this action? | `orders:write` | `session.user.permissions` (UI) and `requirePermission` (API) |
| **Role** | Is the caller a given role? | `warehouse_supervisor` | `isRole`, `can` in `packages/domain/src/rbac.ts` (avoid checking role names in UI; check permissions instead) |
| **Feature** | Is the capability turned on for this store or plan? | Shopify two-way sync enabled; COD module on | Settings and tenant configuration (not an auth check; a product flag). Do not mix with permissions. |
| **Resource** | Does this specific record belong to the caller and is it in their scope? | order 1234 belongs to org A; caller is in org A | Server: ownership check (section 9.2) and RLS (section 9.3) |
| **Organization** | Which organization (tenant) is the caller working in, and does the request say the same? | active workspace in the header or session | Session user `workspace`; API `tenantId` from the principal; RLS `app_perm_orgs()` |

Rules of thumb:

- A **feature flag** hides something for everyone, including owners. A **permission** hides something for some people. Do not use a permission check to fake a feature flag, or the reverse.
- The **resource** level is the one people forget. A correct permission check with no ownership check is an IDOR (section 0).
- The **organization** level matters more in a multi-tenant console than in a single-company one. Section 4.

---

## 4. Multi-tenant UI

SATURN is a multi-organization system. Its RLS policies are written for many organizations (`app_perm_orgs` returns every organization where the caller's role grants the permission, see section 9.3). The console, however, usually works in one organization at a time. Three things must stay consistent.

1. **The active organization is in one place.** A user who belongs to two organizations needs a visible switcher, and every query key must include the organization id. Otherwise cache entries from organization A show under organization B. (SATURN's session has a single `workspace`; multi-org switching is unverified, see section 14.)
2. **Permissions are per organization.** The same person can be `owner` in one organization and `viewer` in another. The `permissions` array in the session must be the one for the active organization, not a union. A union would show buttons that the server refuses in the other organization.
3. **Platform administrators are not members.** SATURN gives the platform super admin a separate menu (`navSectionsFor`, `nav-model.ts:365-368`) and blocks them from business pages (`AppShell.tsx:149-152`). Keep that split. A platform admin must not get business permissions by accident.

Checklist for any new multi-tenant screen:

- Query keys include the organization id (or the whole session is cleared on switch, section 8).
- The permission used is the one for the active organization.
- The server takes the organization from the authenticated principal, never from a request body the client chose.
- A link to a record of another organization shows the forbidden state, not "not found" with details that reveal the other tenant's data. OWASP suggests the same answer for "missing" and "not yours" so IDs cannot be probed (section 9.2).

---

## 5. Role matrix: which UI each role sees

### 5.1 The roles that exist

The user asked for a six-role e-commerce matrix (Owner, Admin, Manager, Support, Warehouse, Marketing). SATURN does not have that list. Its real roles are in `packages/domain/src/rbac.ts:30-41`:

`owner`, `manager`, `warehouse_supervisor`, `sales_agent`, `warehouse`, `finance`, `support`, `viewer`.

Mapping to the requested names (a proposal, not a decision; see open questions in section 14):

| Requested role | SATURN role today | Note |
| --- | --- | --- |
| Owner | `owner` | Same. Gets every permission (`rbac.ts:44`). |
| Admin | none | `manager` is closest (team and settings read), but it cannot write settings. Open question. |
| Manager | `manager` | Same. No `finance:read`, no `settings:write`. |
| Support | `support` | Same. Customers write, orders read, no order writes. |
| Warehouse | `warehouse`, `warehouse_supervisor` | Two levels. Supervisor also sees every location (comment `rbac.ts:67`). |
| Marketing | none | Closest is `viewer` with reports, or `sales_agent`. Marketing would need a new role and possibly a new permission (for example campaigns). Open question. |

### 5.2 Matrix

Permissions per role are taken from `ROLE_PERMISSIONS` in `packages/domain/src/rbac.ts:44-117`. The "UI" column names the navigation item or control and the permission that gates it in the console. Yes = the role holds the permission, so the console shows the item.

| UI area (what the person sees) | Gate in console (file) | owner | manager | warehouse_supervisor | sales_agent | warehouse | finance | support | viewer |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Orders list and order detail | `orders:read` (`nav-model.ts:89`) | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Order action buttons: validate, status moves, cancel | `orders:write` (`OrderDetailPage.tsx:56`) | Yes | Yes | No | Yes | No | No | No | No |
| Profit and margin on an order | `finance:read` (`OrderDetailPage.tsx:53`) | Yes | No | No | No | No | Yes | No | No |
| Warehouse area | `inventory:write` (`nav-model.ts:142`) | Yes | Yes | Yes | No | Yes | No | No | No |
| Delivery and To-ship | `orders:read` (`nav-model.ts:136`, `148`) | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Reports and analytics | `reports:read` (`nav-model.ts:60`, `78`) | Yes | Yes | Yes | No | No | Yes | No | Yes |
| Customers (read) | `customers:read` (in `rbac.ts`) | Yes | Yes | No | Yes | No | No | Yes | No |
| Approvals (nav item) | `orders:read` (`nav-model.ts:103-108`) | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Approvals (decide) | `approvals:decide` (in `rbac.ts`; not the nav gate) | Yes | Yes | No | No | No | Yes | No | No |
| Morning report | `settings:write` (`nav-model.ts:72`) | Yes | No | No | No | No | No | No | No |
| Team (users) | `users:write` (`rbac.ts`, manager comment) | Yes | Yes | No | No | No | No | No | No |
| Audit trail | `audit:read` (in `rbac.ts`) | Yes | Yes | No | No | No | Yes | No | No |
| Platform area | `platformAdmin` flag, not a role (`AppShell.tsx:146-155`) | No | No | No | No | No | No | No | No |

Notes on this table:

- It is derived from code, not from a screen-by-screen test. The "Gate in console" column is the check I read. Some navigation items were not read line by line (for example the full team and settings screens). Treat unchecked rows as derived, see section 14.
- The **Approvals** row shows a mismatch. The nav item needs `orders:read`, but the decision needs `approvals:decide`. A `support` user sees the approvals list but cannot decide. That may be intended. It is a gap to confirm (section 10.5).
- The **Platform** row is not a role. A platform administrator belongs to no business. The business roles above never reach `/platform`.
- A `viewer` sees every read area and no write control. That is the "read-only" pattern in section 6.

### 5.3 Matrix to UI behaviour

For each cell:

- Yes: show the item, enabled.
- No, with a reason the person can act on: show the item disabled with the reason (section 6.2), only for actions the person may later get.
- No, and the person should never know the feature exists: hide it (section 6.1).

---

## 6. Hide vs disable-with-reason

The same permission check can end in three UI outcomes. Choose by one question: **would this person benefit from knowing the control exists?**

### 6.1 Hide

Use when the feature is irrelevant to the person's job, or when showing it would leak information (for example another team's internal tools, or a platform-only menu).

- Navigation items the person can never use (`visibleNavSections`, `nav-model.ts:370-384`).
- Platform-only menu for business users (`navSectionsFor`, `nav-model.ts:365-368`).
- Controls that reveal sensitive numbers (margin for a warehouse user). Hiding the number is better than showing a locked padlock next to it.

Hiding is not the same as not checking. The route still needs a server check.

### 6.2 Disable with a reason

Use when the person may want the action later, and knowing why it is blocked helps them. Examples:

- "Validate" for a viewer: disabled with "Needs the order-write permission. Ask your manager."
- "Cancel" on a shipped order: disabled with the state reason ("Shipped orders cannot be cancelled"). This is a domain state reason, not a permission reason. Keep the two reasons different.

Rules:

- Always give the reason as text next to the control or in a tooltip that also works on touch and for screen readers (`aria-describedby` pointing at the reason). A disabled button that only shows a tooltip on hover is invisible on touch screens.
- Do not disable by colour alone. Use the disabled attribute and text.
- Keep the disabled control focusable if the reason must be read by keyboard users. A native `disabled` button is not focusable; use `aria-disabled="true"` with a click handler that does nothing and shows the reason. (WAI-ARIA practice; see section 14.)
- Do not show a reason that reveals a permission name to a person who should not know the name. For most SATURN users, "Ask a manager" is enough.

### 6.3 Current SATURN behaviour

`OrderDetailPage.tsx` mostly hides action buttons when the person lacks `orders:write`. Compare with the "validate" button at line 195 (`canWrite && (detail.nextStatuses ?? []).includes("validated")`): the button is not rendered at all for a viewer. That is "hide". Under section 6.2 it would be "disable with a reason" for a manager-in-training, which is a UX choice to decide in Phase B.

### 6.4 Decision table

| Situation | Outcome | Reason |
| --- | --- | --- |
| No permission, never relevant to the job | Hide | Noise; no leak |
| No permission, but the person may be granted it | Disable with reason | Teaches the path |
| No permission, data is sensitive (margin, another team's data) | Hide the number or the section | Do not show a locked value |
| Permission held, state forbids the action | Disable with state reason | Domain rule, not authz |
| Permission held, server refused anyway (stale) | Forbidden state (section 7) + refetch permissions | Recover, do not guess |

---

## 7. Unauthorized (401) vs forbidden (403)

These are different UI states, not two flavours of "error". The research glossary defines them: **401** means not authenticated; **403** means authenticated but not allowed. Section 3 of doc 03 lists both as states 17 and 18 with their UI rules. The short version for this document:

| | Unauthorized (401) | Forbidden (403) |
| --- | --- | --- |
| Meaning | No valid session, token expired or revoked | Valid session, permission or ownership missing |
| What the person can do | Sign in again | Ask someone with the permission; nothing to retry |
| Retry button | Not useful; send to sign-in | No (retrying cannot change it) |
| Keep the draft | Yes, if possible (doc 03) | Yes, the draft is still theirs |
| SATURN code | `setUnauthorizedHandler` clears the session and goes to `/login` (`lib/auth/store.ts:61-67`) | `ErrorState` 403 branch: "not available to you", no Retry (`components/ui/ErrorState.tsx:26-36`) |
| Route-level | Platform or business guard in `AppShell.tsx` | `Guarded` shows `access.deniedTitle` (`AppShell.tsx:158-160`) |

Rules:

- Never show a 403 as "Something went wrong" with Retry. The person will retry forever.
- Name the missing thing when it is safe to name it, and the next step. "You need order-write access. Ask your manager." is good. "Missing permission: orders:write" is acceptable for owners and admins only.
- A forbidden view is a status (`role="status"`), not an alert, because nothing has failed. `ErrorState` does this for 403 (`ErrorState.tsx:30`).
- A 401 during use should also keep unsaved drafts where possible. The redirect must not wipe what the person typed.

---

## 8. Stale permissions and clearing caches on user switch

### 8.1 Where permissions live in the browser

- The session is stored in `localStorage` under `saturn.session` (`lib/auth/store.ts:20`, `27-49`). It contains the token and a snapshot of the user, including `permissions`.
- At boot, `fetchSession` calls `GET /v1/auth/me` and replaces the snapshot (`store.ts:91-108`). A 401 clears the session. A network error keeps the last session (so a deploy does not log people out, `store.ts:100-106`).
- The session is also a React Query entry under `SESSION_QUERY_KEY = ["session"]` (`store.ts:111`). `useSession()` reads it (`store.ts:131`).

So the permissions in the UI are the snapshot from the last successful `/auth/me`. They do not update when an owner changes a role, until one of these happens: the page reloads, the session query is refetched, or a 401 occurs.

### 8.2 What goes stale and what the server does

| Event | UI still shows | Server behaviour | Fix |
| --- | --- | --- | --- |
| Owner removes `orders:write` from a manager | Validate button (snapshot) | Next validate returns 403 (if the API reads current memberships) | Show forbidden state; refetch session; hide the button |
| Owner removes a user entirely | Whole console | Token may still be valid until revoked (unverified) | Revoke sessions on removal; next call 401; sign-out |
| Owner adds `finance:read` | Profit hidden | Server returns the number | Refetch session on focus or on a timer, or after any role-change event |
| Token expires | Pages | 401 | Clear session, go to sign-in, keep draft |

Recommendation (Phase B, see section 12): refetch `/auth/me` on window focus and after any 403, and store only a short-lived copy of permissions.

### 8.3 Clearing caches on user switch

Two places in SATURN clear data:

- Logout: `Topbar.tsx:62-68` calls `logout()` then `queryClient.clear()`, then navigates to `/login`. This is correct: the previous user's data leaves memory before the next sign-in.
- 401: `setUnauthorizedHandler` clears the stored session and calls `window.location.assign("/login")` (`store.ts:61-67`). A full page load empties memory, so the cache goes too.
- Partial clears: `ProductDetailPage.tsx:421` and `PlatformStorePage.tsx:149` remove single keys after an action. They are not user-switch logic.

Gap to check (unverified here): `useSetSession` puts a new session into the cache (`store.ts:113-125`) but does not clear other queries. If the login screen can be reached without a page load (for example a "switch account" link that calls `login()` directly), the new user could see the previous user's cached lists until they refetch. Section 14 lists this as an open question.

Rule for any user switch (login, logout, token refresh with a different user id, organization switch):

1. Compare the new user id and organization id with the old ones.
2. If either changed: `queryClient.clear()` (or remove every key that starts with the organization or user), and reset any client-only state that holds personal data (drafts, filters, the command palette history).
3. Do not rely on the UI to hide the previous user's data. The cache is data.

Pure helper idea (illustrated by `onUserSwitch` in `01-client-gate.ts`, scratchpad, not in the repository): clearing on id change is a one-line check, but it must be wired to every place the session can change.

---

## 9. Backend enforcement

Everything above is the UI. This section is the part that actually protects the data. Three layers, each one a different defence.

### 9.1 Fastify preHandler: the permission check on the route

Fastify runs hooks in a fixed order: `onRequest`, `preParsing`, `preValidation`, `preHandler`, `preSerialization`, `onError`, `onSend`, `onResponse` (Fastify hooks reference, fetched; section 13). `preHandler` runs after validation and before the handler. An async hook that throws makes Fastify send an error response with the status code you set (for example via `reply.code()`).

SATURN does this with `requirePermission(authenticator, permission)` in `apps/api/src/contexts/platform/auth/context.ts:45-66`. It authenticates the caller, then throws `ForbiddenError` (403) for a user without the permission, or `ApiKeyScopeError` for an API key without the scope. Route files attach it with `preHandler` (`orders/routes.ts:41`, `79`, `232`, `304`, and so on).

A simplified version (type-checked, see section 13 for where the file is):

```ts
// 02-server-guard.ts, excerpt
export function requirePermission(
  authenticate: (request: FastifyRequest) => Promise<Principal>,
  permission: Permission,
) {
  return async function preHandler(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
    const principal = await authenticate(request);   // 401 if no principal
    if (!principal.permissions.has(permission)) {
      throw new ForbiddenError(permission);          // 403
    }
    request.principal = principal;
  };
}
```

Points to check in every route:

- The guard runs before the handler. A handler that reads the database first is a bug.
- Deny by default: a route with no `preHandler` should fail a lint or test. SATURN's `audit-coverage.test.ts` checks audit calls, not permission guards (unverified whether an equivalent test exists; section 14).
- The guard checks the permission for the organization of the request, not a global one. Permissions come from memberships, so the principal must be built from the active organization.

### 9.2 Ownership check: the object, not only the type

The permission says "this person may read orders". It does not say "this order is theirs". That second question is the object-level check, and it is where IDORs happen (section 0).

```ts
// 02-server-guard.ts, excerpt
export async function loadOwnedOrder(
  principal: Principal,
  orderId: string,
  findOrder: (id: string) => Promise<OrderRow | null>,
): Promise<OrderRow> {
  const order = await findOrder(orderId);
  // Same answer for "missing" and "other tenant" so IDs cannot be probed.
  if (order === null || order.organizationId !== principal.organizationId) {
    throw new ForbiddenError("object");
  }
  return order;
}
```

Notes:

- Returning 403 for both "missing" and "other tenant" leaks nothing. Some teams prefer 404 for "not yours" so that the existence of an ID is hidden. Either is defensible; pick one per API and test it. OWASP's guidance is that guessing an ID should not grant access, which both answers satisfy.
- Ownership in SATURN is usually the `organization_id` column. Some objects have a second level: an order belongs to a location, and a warehouse-only user may need location scope. That is ABAC-like and not implemented as such (section 2.2).
- Do the check in the same transaction that reads or writes the row, or use RLS (9.3), so a race cannot change the owner between check and use.

### 9.3 Postgres row-level security (RLS)

The database is the last line. If an application query forgets `where organization_id = ...`, RLS still limits the rows. Postgres documentation (fetched; section 13) says that once RLS is enabled, a table with no policy returns no rows and allows no changes (default deny). `USING` decides which existing rows a command may see or act on; `WITH CHECK` decides which rows may be written; if `WITH CHECK` is omitted, `USING` is reused. Table owners and roles with `BYPASSRLS` skip policies unless `FORCE ROW LEVEL SECURITY` is set.

SATURN's policies use the helper `app_perm_orgs(p_perm)`, which returns the organizations where the signed-in user's role grants the permission (`supabase/migrations/20261201000200_rls_once_per_statement.sql:32-38`). The policy on the shopify queue (`supabase/migrations/20261210000500_shopify_user_edits_queue.sql:37-38`) is a real example:

```sql
create policy shopify_pending_writes_read on shopify_pending_writes for select
  using (organization_id = any ((select app_perm_orgs('orders:read'))::uuid[]));
```

Notes:

- This is a read policy. A write needs its own policy (`for insert`, `for update`) with `with check`. Do not assume the read policy covers writes.
- The array form, with the `select` wrapper, is the house rule in the migration header (`20261201000200_rls_once_per_statement.sql:20-21`). It lets Postgres evaluate the function once per statement.
- `app_perm_orgs` is `security definer` and reads `auth.uid()`. The function must stay in a schema the application cannot alter.
- The API connects as an application role (`ops_app`, per the grant in the migration). Check that role does not have `BYPASSRLS`; otherwise RLS is silently off. (Verification of the role attributes was not done for this doc; section 14.)

### 9.4 How the three layers fit

```mermaid
flowchart LR
  UI[Console UI<br/>hide or disable<br/>convenience only] -->|bearer token| API
  API[Fastify route<br/>requirePermission<br/>preHandler] --> OWN[Service<br/>ownership check<br/>by organization id]
  OWN --> DB[(Postgres<br/>RLS policies<br/>app_perm_orgs)]
  X[Direct API call<br/>edited JS<br/>replayed request] -.skips UI.-> API
  DB -->|rows of allowed orgs only| OWN
  API -->|403 or 200| UI
```

Each layer answers a different question: the route says "may this role call this operation?", the service says "is this object in my organization?", and the database says "may this connection see this row at all?". A bug in one layer should be caught by another.

---

## 10. In SATURN

File references are relative to the repository root. Line numbers were read on the current branch.

### 10.1 Navigation filtering (the UI permission list)

- `apps/web/src/layout/nav-model.ts:35-42`: `NavItem` has an optional `permission`. Absent means "every signed-in user sees it".
- `nav-model.ts:51-` onward: `NAV_SECTIONS` lists each item with its permission. Examples: Analytics and Reports need `reports:read` (`nav-model.ts:60`, `78`); Morning report needs `settings:write` (`nav-model.ts:72`); Orders needs `orders:read` (`nav-model.ts:89`); Warehouse needs `inventory:write` (`nav-model.ts:142`).
- `nav-model.ts:365-368`: `navSectionsFor` returns the platform menu for a platform admin, the business menu otherwise.
- `nav-model.ts:370-384`: `visibleNavSections(sections, permissions)` filters items and drops empty sections. This is a pure function, which is good: it is unit-tested (`apps/web/src/lib/nav-visibility.test.ts`).
- `nav-model.ts:391-402`: `requiredPermissionFor(path, sections)` finds the longest matching nav path and returns its permission. It is used for route guards. It skips `/` (the dashboard), and any path not in the nav gets `undefined`, meaning no check (see 10.3).

### 10.2 Route guard in the layout

- `apps/web/src/layout/AppShell.tsx:142-162`, function `Guarded`.
  - Platform admins are sent to `/platform` and kept there (`AppShell.tsx:149-152`).
  - Business users on `/platform` see the denied empty state (`AppShell.tsx:153-155`).
  - For other paths: `requiredPermissionFor(pathname)` returns the permission, and if the session lacks it, the page renders `EmptyState` with `access.deniedTitle` (`AppShell.tsx:156-160`), otherwise `Outlet` (`AppShell.tsx:161`).
- This is the UI route guard. It is convenience. A user who types a URL that is not in the nav (for example a route added later without a nav entry) gets through the client guard, and the API is then the only check.

### 10.3 Gap: the client guard depends on the nav table

`requiredPermissionFor` only knows the nav items. A page reachable by URL but not listed in `NAV_SECTIONS` has no client check at all. The server must still refuse it, and the UI would then show the page with a 403-driven error. This is acceptable only if every such route is covered on the server. Phase B should derive route permissions from one table (section 12).

### 10.4 Session and tokens

- `apps/web/src/lib/auth/store.ts:20`: storage key `saturn.session`.
- `store.ts:27-49`: read and write the session in `localStorage`. The token lives there, which means any script running on the page can read it. That is the usual trade-off for a single-page app with bearer tokens; the alternative (an HttpOnly cookie) is a server-side change. Not decided here; open question in section 14.
- `store.ts:61-67`: 401 handler, clears session, goes to `/login` unless already there.
- `store.ts:91-108`: `fetchSession` validates on boot; a 401 clears; other errors keep the session.
- `store.ts:111`: `SESSION_QUERY_KEY`. `store.ts:131`: `useSession()`.

### 10.5 Permission checks inside pages

- Counted with `grep -rn "permissions?*\.includes(" apps/web/src/pages`: 22 matches in 15 files. Layout components add more (`CommandPalette.tsx`, `SyncFab.tsx`, `AppShell.tsx`, `ProductsPage.tsx`, `ProductDetailPage.tsx`, `OrderDetailPage.tsx`).
- The checks are scattered inline strings. Each page repeats `session?.user.permissions?.includes("...") ?? false`. A typo in a permission string fails silently (the control just never shows). The `Permission` type in `packages/domain/src/rbac.ts` could be shared with the web app to catch this, but the web app does not import it in these pages (not verified for every file).
- Example: `apps/web/src/pages/dashboard/DashboardPage.tsx:24-27` computes `canWrite`, `canSetup`, `canReadOrders`, `canReadReports` from four strings. This is the v1.7 dashboard gate.
- The approvals gap (section 5.2): the nav uses `orders:read`, and the decision lives behind `approvals:decide` on the server. Confirm which the business wants.

### 10.6 Order detail: the action gates

- `apps/web/src/pages/orders/OrderDetailPage.tsx:52-56`: `canSeeProfit = permissions.includes("finance:read")` and `canWrite = permissions.includes("orders:write")`, with a comment that validate, status moves, cancel and returns need `orders:write`.
- `OrderDetailPage.tsx:195`: "validate" renders only when `canWrite` and the next status list includes `validated`.
- `OrderDetailPage.tsx:205`: other next statuses are shown only when `canWrite` (`(canWrite ? detail.nextStatuses ?? [] : [])`).
- `OrderDetailPage.tsx:229`: cancel renders only when `canWrite` and `nextStatuses` includes `cancelled`.
- These are hide gates (section 6.1). The server enforces the same permission (10.7).
- This is the state of the working tree (the file has uncommitted changes per the git status at session start). The gate is the change v1.7 describes; confirm it is in the committed version before citing it as shipped.

### 10.7 Server: orders routes

- `apps/api/src/contexts/sales/orders/routes.ts:41`: `POST /v1/orders/:id/transition` uses `requirePermission(requestAuth, "orders:write")`.
- `routes.ts:79`, `227`, `232-233` (validate), `266`, `284`, `304`: other mutating routes use `orders:write`.
- `routes.ts:110`, `119`, `151`, `166`: read routes use `orders:read`.
- `routes.ts:151-158`: `GET` order detail (read permission) returns `nextStatuses: nextStates(detail.order.status)` and `canStartReturn`. The list of next statuses is returned to every reader, including a viewer. That is harmless if the server refuses the transition (which it does, at `routes.ts:41`), but it tells a viewer what they could do. It is also a reason the UI can show "disabled with reason" accurately (section 6.2). Decide in Phase B whether the list should depend on permission.
- The transition handler records an audit entry (`routes.ts:62`: `order.transitioned`), in line with the audit rule.

### 10.8 Server: permission model

- `packages/domain/src/rbac.ts:1-28`: `PERMISSIONS`, a `const` tuple. The type `Permission` is derived from it (`rbac.ts:28`). Good: a typo is a compile error on the server.
- `rbac.ts:30-41`: `ROLES`.
- `rbac.ts:44-117`: `ROLE_PERMISSIONS`. Owner gets all permissions by reference (`rbac.ts:44`).
- `rbac.ts:133-147`: `isRole`, `permissionsFor`, `can`.
- `apps/api/src/contexts/platform/auth/context.ts:14`: `userCan(user, permission)`; `context.ts:45-66`: `requirePermission`; `context.ts:61-63`: API key scopes are checked against the same permission strings.

### 10.9 Database: RLS

- `supabase/migrations/20261201000200_rls_once_per_statement.sql:20-21`: house rule for policies.
- `...:24-30` (approximately): `app_member_orgs()`, used for membership-only reads.
- `...:32-38`: `app_perm_orgs(p_perm)`.
- `supabase/migrations/20261210000500_shopify_user_edits_queue.sql:35-39`: RLS enabled on `shopify_pending_writes`, a select policy on `orders:read`, and grants restricted to `ops_app`.
- Not verified in this document: that every tenant table has RLS enabled and the policies above. A query over `pg_class` / `pg_policies` against a local database would verify it (not run here: the live database must not be touched, see the root CLAUDE.md).

### 10.10 Forbidden and unauthorized UI states

- `apps/web/src/components/ui/ErrorState.tsx:26-36`: a 403 `ApiError` renders the calm "not available to you" state, with `role="status"` and no Retry. Other errors keep the alert and Retry.
- `AppShell.tsx:158-160`: route-level denial uses `EmptyState`, not `ErrorState`. These are two different components for the same idea (no access). Phase B should use one forbidden component for both (section 12).
- Recorded as added in v1.7 per the owner's notes: the dashboard gate and the 403 no-access state. The version label is `apps/web/src/layout/SaturnVersion.tsx`.

### 10.11 Logout and cache

- `apps/web/src/layout/Topbar.tsx:62-68`: logout clears the session, then `queryClient.clear()`, then navigates to `/login`.
- `lib/auth/store.ts:61-67`: 401 path. Full reload clears memory.

---

## 11. Pitfalls

1. **Checking the role name in the UI.** `if (user.role === "manager")` breaks when the role set changes, and roles can be customised per organization. Check the permission string.
2. **Checking the permission only in the UI.** Section 0. The server check is the one that counts.
3. **Permission check on the list, not the object.** A list filtered by organization is fine; a detail route reading `/orders/:id` without ownership is an IDOR.
4. **Two different "no access" messages.** The route guard says "access denied" and the API says "forbidden". Users see both. Use one component (section 10.10).
5. **Union of permissions across organizations.** It shows controls the server refuses in the other organization.
6. **Cached permissions after a role change.** Refetch on focus and after any 403 (section 8).
7. **Cache from the previous user.** Clear on user or organization change (section 8.3).
8. **Giving a permission through a feature flag.** A feature flag is not a permission and cannot be removed from one person.
9. **Disabled button with no reason.** Confusing for everyone; invisible on touch (section 6.2).
10. **Missing deny-by-default.** A new route without `preHandler` is open to any signed-in user. Add a test that lists every route and its guard (OWASP: check on every request, globally).
11. **Relying on RLS alone.** RLS does not know which permission the route needed. Use both: route permission plus RLS.
12. **Table owner or `BYPASSRLS` role used by the API.** Policies are skipped silently.
13. **Showing a platform-admin menu to business users (or the reverse).** Keep the split at the route and the menu.
14. **Permission strings typed by hand in many files.** Typos become silent hidden controls. Export and reuse the permission type on the client (Phase B).

---

## 12. Phase B recommendations (ranked)

Ranked by risk reduction for the cost. Each needs the owner's approval before any change (research plan decision 1).

1. **Make the server the only source of truth for "may I", and stop trusting the snapshot for actions.** On any 403, refetch the session and re-render. Add a test: a lower-privileged API key or user gets `403` on each mutating route (one table-driven test over every route in `openapi.ts`). Highest value, lowest UI cost.
2. **Deny by default on routes.** A test that fails when a route in `packages/contracts/src/openapi.ts` has no permission guard (or is not in an explicit public list). Pairs with the audit-coverage test style already in the repo.
3. **One permission table for the client.** Move `PERMISSIONS` and the nav permission map into a shared module the web app imports (the domain package is pure and can be imported by the web app if the lint rule allows, otherwise a generated copy). Removes the 22 inline string checks and makes `requiredPermissionFor` and the page checks the same list.
4. **One forbidden component.** Use `ErrorState` 403 and the route `EmptyState` denial through one `Forbidden` component with the text from `access.deniedTitle` and `access.deniedBody`. Keep `role="status"`.
5. **Hide vs disable policy written down and applied.** Actions a person might be granted: disabled with a reason (`aria-disabled`, text, focusable). Actions never relevant: hidden. Apply first to order actions (section 6.3), then to the dashboard.
6. **Clear caches on every session change.** Compare user and organization id in one place (the session store) and clear the query cache when they differ. Wire `useSetSession` and the logout path to the same helper.
7. **Route permission from the route table, not from the nav only.** Section 10.3: a page reachable by URL must have a declared permission even if it is not in the nav.
8. **Resolve the role mapping with the owner.** Admin and Marketing do not exist in SATURN (section 5.1). Decide whether to add roles or to map the request onto `manager` and `sales_agent`. Record the decision in `saturn/docs/product/NEEDS_FROM_YOU.md` (the root CLAUDE.md asks for this).
9. **Approvals gate.** Decide whether the approvals list needs `approvals:decide` or `orders:read` (section 5.2).
10. **Review what `nextStatuses` reveals to read-only users** (section 10.7). Optional; low risk because the server refuses the write.
11. **Token storage review.** Whether the bearer token should stay in `localStorage` or move to an HttpOnly cookie is a server and product decision (section 10.4). Not for Phase B without a security review.

Do not do in Phase B: add a client-side policy engine or ABAC. The rules are few and the server already enforces them; a second engine in the browser adds a second source of truth.

---

## 13. Sources

Fetched for this document (four official pages, as allowed by the plan). Each claim above that cites one of them was taken from the fetched summary, not from a full read of the page.

| Source | URL | Used for | Fetched |
| --- | --- | --- | --- |
| OWASP Authorization Cheat Sheet | https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html | Client-side checks not decisive; server-side on every request; object-level and IDOR; deny by default | Yes (summary via WebFetch) |
| NIST SP 800-162, Guide to ABAC Definition and Considerations | https://csrc.nist.gov/pubs/sp/800/162/upd2/final | ABAC definition; subject, object, operation, environment attributes; publication date | Yes (summary via WebFetch; the page did not give the RBAC-supplement statement, so that is unverified) |
| PostgreSQL 17 docs, Row Security Policies (`ddl-rowsecurity`) | https://www.postgresql.org/docs/current/ddl-rowsecurity.html | Default deny with RLS enabled and no policy; `USING` vs `WITH CHECK`; owners and `BYPASSRLS`; `FORCE ROW LEVEL SECURITY` | Yes (summary via WebFetch) |
| Fastify docs, Hooks | https://fastify.dev/docs/latest/Reference/Hooks/ | Hook order; `preHandler` placement; throw in async hook sends error response; `reply.code()` | Yes (summary via WebFetch) |

Not fetched (listed for completeness; the plan allows no other fetches): WAI-ARIA Authoring Practices for disabled controls, RFC 6750 (bearer tokens), OWASP ASVS. Anything resting on these is marked unverified in section 14.

Repository sources read: the files cited in section 10, plus `docs/ui-architecture-research/RESEARCH_PLAN.md`, `01-UI-ARCHITECTURE-FUNDAMENTALS.md` (sections 1.1 and 1.4), and `03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md` (section 2.1 and the table at around line 136).

---

## 14. Unverified claims and open questions

### 14.1 Unverified claims

- ReBAC description (section 2.3): general background, not from a fetched source.
- Zanzibar as the example system for ReBAC: general knowledge, not checked.
- "Disabled native buttons are not focusable; `aria-disabled` keeps them focusable": common WAI-ARIA practice, not fetched. Verify against the APG before Phase B.
- NIST's statement that ABAC supplements RBAC: the fetched summary did not contain it. Not confirmed.
- Whether SATURN's API re-reads memberships on every request (so a role change takes effect at once on the server). Not read; section 8.2 assumes it. Needs a read of the auth context in `apps/api/src/contexts/platform/auth/`.
- Whether the bearer token is accepted after the user is removed. Not tested.
- Whether every tenant table has RLS enabled with the policies described. Only two migrations were read (section 10.9).
- Whether the API's database role bypasses RLS. Not checked (no live or local database was queried; the root CLAUDE.md forbids live tests).
- Whether an equivalent of `audit-coverage.test.ts` exists for permission guards on every route. Not checked.
- The v1.7 dashboard gate and 403 state: taken from the owner's note and the code at `DashboardPage.tsx:24-27` and `ErrorState.tsx:26-36`. The working tree has uncommitted changes to `OrderDetailPage.tsx` and `ErrorState.tsx` (git status at session start), so the committed state may differ.
- The 22 inline permission checks in `pages/` (section 10.5) come from a single grep; a line that spans two lines could be missed.
- Matrix cells for rows not read line by line (section 5.2 notes).

### 14.2 Open questions for the owner

1. Which roles do the business and team actually need? Admin and Marketing are not in SATURN (section 5.1).
2. Should `support` see the approvals decision screen, and should `sales_agent` be able to validate orders (today they can, `orders:write`)?
3. Should a read-only user see the list of next statuses (section 10.7)?
4. Should a removed user be signed out at once (revoke sessions) or at the next request?
5. Is the token in `localStorage` acceptable for the business, or should it move to an HttpOnly cookie in a later phase?
6. Does any screen need organization switching for one person (section 4)? If yes, the session model needs a workspace switcher.
7. For a denied object (another organization's order): 403 or 404? (Section 9.2.)
8. Do platform administrators need the business screens for support tasks? Today they are redirected away (`AppShell.tsx:149-152`).

### 14.3 Things this document did not do

- No application code was changed. No test was run against a live or local database.
- No Shopify or Bosta call was made.
- The type-check covers the snippets in section 9 and 1 only, not the SATURN files cited.

---

## Appendix A. Client-side gate code (type-checked)

This file is in the scratchpad, not in the repository: `/private/tmp/claude-502/s/616130458840/scratchpad/doc04/01-client-gate.ts`. It is framework-free and illustrates the pure decision (`gateAction`), the nav filter (`visibleItems`) and the cache clear helper (`onUserSwitch`). It is not wired into SATURN.

```ts
export type Gate =
  | { readonly kind: "show" }
  | { readonly kind: "hide" }
  | { readonly kind: "disable"; readonly reasonKey: string };

export function gateAction(
  user: SessionUser | null,
  required: Permission,
  mode: "hide" | "disable",
): Gate {
  if (user?.permissions.includes(required)) return { kind: "show" };
  if (mode === "hide") return { kind: "hide" };
  return { kind: "disable", reasonKey: "access.needs." + required.replace(":", "_") };
}
```

The file also contains a compile-time check that a misspelt permission string (`"orders:wirte"`) is rejected, using `@ts-expect-error`. That check is what makes the permission type useful in section 12, item 3.

Note on the reason key: `access.needs.orders_write` is an illustrative i18n key. Under the house rule, every UI string goes into the page's `i18n.ts` in both `ar` and `en`. Do not ship this key shape without adding the strings.

## Appendix B. Server guard code (type-checked)

Full version: `/private/tmp/claude-502/s/616130458840/scratchpad/doc04/02-server-guard.ts`. It contains `requirePermission`, `ForbiddenError`, `loadOwnedOrder`, and `registerRoutes`, which wires a `GET /v1/orders/:id` route. The excerpts in section 9 are the same code.

What was checked: the file compiles under SATURN's strict options (`tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `verbatimModuleSyntax`, and so on), using the TypeScript compiler from the repo, with a `paths` entry pointing `fastify` at `apps/api/node_modules/fastify`. It compiled with no errors. It is not wired into the API and does not replace `requirePermission` in `context.ts`.

The RLS SQL in section 9.3 is quoted from the migration and was not executed.

---

*End of document.*
