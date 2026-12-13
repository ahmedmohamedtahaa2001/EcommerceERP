import { describe, expect, it } from "vitest";

import { NAV_SECTIONS, visibleNavSections, workspaceNavSections } from "../../layout/nav-model";
import {
  allowedQuickActions,
  DEFAULT_WORKSPACE,
  ROLE_WORKSPACES,
  WORKSPACE_ROLES,
  workspaceFor,
} from "./role-workspace";

const allPaths = new Set(NAV_SECTIONS.flatMap((s) => s.items).map((i) => i.to));

describe("role workspaces", () => {
  it("defines every role, and every focus path is a real menu item", () => {
    for (const role of WORKSPACE_ROLES) {
      for (const path of ROLE_WORKSPACES[role].focus) {
        expect(allPaths.has(path), `${role}: ${path}`).toBe(true);
      }
    }
  });

  it("falls back to today's console for an unknown or missing role", () => {
    expect(workspaceFor(null)).toBe(DEFAULT_WORKSPACE);
    expect(workspaceFor("constructor")).toBe(DEFAULT_WORKSPACE);
    expect(workspaceFor("warehouse").layout).toBe("floor");
  });

  it("only offers quick actions the person's permissions allow", () => {
    const ids = allowedQuickActions(ROLE_WORKSPACES.manager, ["orders:read"]).map((a) => a.id);
    expect(ids).toEqual(["toShip"]);
  });
});

describe("workspaceNavSections", () => {
  it("puts the role's screens first, in order, without duplicates", () => {
    const visible = visibleNavSections(NAV_SECTIONS, ["orders:read", "customers:read"]);
    const sections = workspaceNavSections(visible, ["/support", "/customers", "/finance/cod"]);
    expect(sections[0]?.labelKey).toBe("nav.section.myWork");
    // /finance/cod is not allowed for this person, so it is skipped.
    expect(sections[0]?.items.map((i) => i.to)).toEqual(["/support", "/customers"]);
    const rest = sections.slice(1).flatMap((s) => s.items).map((i) => i.to);
    expect(rest).not.toContain("/support");
    expect(rest).not.toContain("/customers");
  });

  it("leaves the menu unchanged when no focus item is visible", () => {
    const visible = visibleNavSections(NAV_SECTIONS, ["orders:read"]);
    expect(workspaceNavSections(visible, [])).toEqual(visible);
  });
});
