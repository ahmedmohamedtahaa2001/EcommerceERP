# UI Architecture Research (SATURN)

How a modern React app decides **what** to show, **when**, **where**, and **to whom**, and how SATURN's console does it today. Written December 2026 for the SATURN redesign. The plan and decisions are in [RESEARCH_PLAN.md](RESEARCH_PLAN.md).

## Documents

| # | Doc | Read it when you… | Review |
|---|---|---|---|
| 01 | [UI Architecture Fundamentals](01-UI-ARCHITECTURE-FUNDAMENTALS.md) | design components, the design system, or split a big page | independent review, PASS |
| 02 | [Conditional Rendering & Visibility](02-CONDITIONAL-RENDERING-AND-VISIBILITY.md) | choose between not rendering, hiding, and unmounting | independent review, PASS |
| 03 | [UI State & State Machines](03-UI-STATE-MANAGEMENT-AND-STATE-MACHINES.md) | handle loading, empty, error, stale, offline, forbidden | independent review, PASS |
| 04 | [Role-Based UI & Permissions](04-ROLE-BASED-UI-AND-PERMISSIONS.md) | show or hide anything by permission | author only |
| 05 | [Routing & Navigation](05-ROUTING-AND-NAVIGATION-ARCHITECTURE.md) | add a route, menu item, breadcrumb or URL filter | author only |
| 06 | [Modals, Drawers & Overlays](06-MODALS-DRAWERS-AND-OVERLAY-MANAGEMENT.md) | build any dialog, drawer, popover or toast | author only |
| 07 | [Forms & Interaction States](07-FORMS-AND-INTERACTION-STATES.md) | build a form | author only |
| 08 | [Responsive & Adaptive UI](08-RESPONSIVE-AND-ADAPTIVE-UI.md) | work on phone layouts, motion, contrast, density | author only |
| 09 | [Dynamic & Server-Driven UI](09-DYNAMIC-AND-SERVER-DRIVEN-UI.md) | consider config-driven widgets or feature flags | author only |
| 10 | [Accessibility & Rendering Performance](10-ACCESSIBILITY-AND-RENDERING-PERFORMANCE.md) | check a11y or speed | author only |
| 11 | [Production UI Architecture](11-PRODUCTION-UI-ARCHITECTURE.md) | plan the redesign: the 7 layers in SATURN and the ordered backlog | orchestrator, not reviewed |

**Review status, honestly:**
- 01–03 passed a separate reviewer agent. The reviewer re-fetched the sources, ran `tsc` on the code and checked the SATURN claims.
- 04–10 were written in budget mode after the owner asked to cut token use. Code blocks were type-checked by their authors, but no separate reviewer checked them. Each doc lists its unverified claims.
- Details: [QUALITY_REVIEW.md](QUALITY_REVIEW.md) and [PROGRESS.md](PROGRESS.md).

## Reading order

- **Owner or planner:** 11, then the "In SATURN" sections of whichever docs it points to.
- **Developer new to the console:** 01 → 02 → 03 → 04 → 05, then 06–10 as needed.

## Cheat sheet

| Question | Answer | Doc |
|---|---|---|
| Hide a button the person can't use? | Hide it if they'll never get it. Disable it with a reason if they could. **The server must refuse anyway.** | 04 |
| Is hiding a route security? | **No.** Only the API (`requirePermission`, RLS) is. | 04, 05 |
| 401 or 403? | 401 = not signed in → login. 403 = signed in, not allowed → calm "not available to you", no Retry. | 03, 04 |
| A background refresh failed? | Keep the rows, and show a small "couldn't refresh" note. | 03 |
| Several booleans for one flow? | Use a discriminated union and a reducer. | 03 |
| A form in a dialog? | Mount it only while open, or key it by record id. No reset effects. | 02, 07 |
| Hide with CSS or unmount? | Unmount to reset state and stop effects. Hide (`hidden`) to keep state and reference ids. | 02 |
| A new overlay? | Use `useDialog` via Modal or Drawer: it portals, traps focus, handles Esc, restores focus and makes the background inert. | 06 |
| Responsive in CSS or JS? | CSS first. JS (`matchMedia`) only when the component tree must differ. | 08 |
| A server-chosen layout? | Not for SATURN today. Compose in code and gate by permission. | 09 |
| Text contrast? | AA = 4.5:1 for body text, 3:1 for large text and UI boundaries. | 10 |

## Learning roadmap

1. **React foundations:** react.dev *Thinking in React*, *Preserving and Resetting State*, *You Might Not Need an Effect* (docs 01–02).
2. **State:** TanStack Query v5 guides (queries, network mode, optimistic updates), then the XState v5 basics (doc 03).
3. **Access control:** OWASP Authorization Cheat Sheet, Postgres row security (doc 04).
4. **Routing:** React Router 7 route objects, `lazy`, `useBlocker` (doc 05).
5. **Accessibility:** WAI-ARIA APG patterns for dialog, tabs and menu button; WCAG 2.2 quick reference (docs 06, 10).
6. **Layout:** MDN container queries, logical properties, `prefers-reduced-motion`, `forced-colors` (doc 08).
7. **Performance:** react.dev `memo` and `useTransition`, code splitting, virtualization only when the data needs it (doc 10).

## Tracking files

[RESEARCH_PLAN](RESEARCH_PLAN.md) · [AGENT_ASSIGNMENTS](AGENT_ASSIGNMENTS.md) · [PROGRESS](PROGRESS.md) · [SOURCE_REGISTER](SOURCE_REGISTER.md) · [QUALITY_REVIEW](QUALITY_REVIEW.md)
