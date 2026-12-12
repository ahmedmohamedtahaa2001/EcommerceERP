import { PERMISSIONS } from "@saturn/domain";
import { describe, expect, it } from "vitest";

import { userCan } from "../src/contexts/platform/auth/context";
import type { AuthUser } from "../src/contexts/platform/auth/types";
import {
  DB_PERMISSIONS_FOR,
  legacyPermissionsFrom,
  satisfies,
} from "../src/infrastructure/supabase/permissions";

// The system role grants from supabase/migrations/20261118000000_clean_rbac_schema.sql.
const WAREHOUSE_STAFF = [
  "catalog:read", "warehouses:read", "inventory:read", "inventory:receive",
  "inventory:putaway", "inventory:count", "inventory:adjust",
  "inventory:transfer", "inventory:receive_transfer", "orders:read",
];
const SALES_AGENT = [
  "catalog:read", "inventory:read", "orders:read", "orders:create",
  "orders:update", "orders:cancel", "customers:read", "customers:read_pii",
  "customers:update", "reports:read",
];
const FINANCE = [
  "catalog:export", "inventory:read", "inventory:export", "orders:read",
  "orders:export", "customers:read", "payments:read", "payments:record",
  "refunds:request", "refunds:approve", "reports:read", "reports:finance",
];

const base: AuthUser = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "a@example.com",
  fullName: "A",
  tenantId: "22222222-2222-4222-8222-222222222222",
  role: null,
};

describe("permission mapping", () => {
  it("maps every saturn permission", () => {
    for (const p of PERMISSIONS) {
      expect(DB_PERMISSIONS_FOR[p], p).toBeDefined();
    }
  });

  it("warehouse staff can write inventory but not products or users", () => {
    expect(satisfies(WAREHOUSE_STAFF, "inventory:write")).toBe(true);
    expect(satisfies(WAREHOUSE_STAFF, "products:read")).toBe(true);
    expect(satisfies(WAREHOUSE_STAFF, "products:write")).toBe(false);
    expect(satisfies(WAREHOUSE_STAFF, "users:write")).toBe(false);
    expect(satisfies(WAREHOUSE_STAFF, "refunds:approve")).toBe(false);
  });

  it("sales agents write orders and customers, not inventory", () => {
    expect(satisfies(SALES_AGENT, "orders:write")).toBe(true);
    expect(satisfies(SALES_AGENT, "customers:write")).toBe(true);
    expect(satisfies(SALES_AGENT, "inventory:write")).toBe(false);
  });

  it("finance approves refunds but cannot change orders", () => {
    expect(satisfies(FINANCE, "refunds:approve")).toBe(true);
    expect(satisfies(FINANCE, "orders:write")).toBe(false);
  });

  it("settings:read only needs membership", () => {
    expect(satisfies([], "settings:read")).toBe(true);
    expect(satisfies([], "settings:write")).toBe(false);
  });

  it("derives the legacy list the web app uses for navigation", () => {
    const legacy = legacyPermissionsFrom(WAREHOUSE_STAFF);
    expect(legacy).toContain("inventory:write");
    expect(legacy).toContain("settings:read");
    expect(legacy).not.toContain("products:write");
  });
});

describe("userCan", () => {
  it("uses database permissions when present", () => {
    const staff: AuthUser = { ...base, permissions: WAREHOUSE_STAFF };
    expect(userCan(staff, "inventory:write")).toBe(true);
    expect(userCan(staff, "products:write")).toBe(false);
  });

  it("keeps the role-based check for the postgres backend", () => {
    const owner: AuthUser = { ...base, role: "owner" };
    const viewer: AuthUser = { ...base, role: "viewer" };
    expect(userCan(owner, "users:write")).toBe(true);
    expect(userCan(viewer, "orders:write")).toBe(false);
  });

  it("an empty database permission set grants only membership", () => {
    const none: AuthUser = { ...base, role: "owner", permissions: [] };
    expect(userCan(none, "users:write")).toBe(false);
    expect(userCan(none, "settings:read")).toBe(true);
  });
});
