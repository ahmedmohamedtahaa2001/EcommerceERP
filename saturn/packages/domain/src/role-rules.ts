/**
 * Rules for the roles an owner makes (G23). The rights are the database keys
 * (`permissions.key`), the finest there are.
 */

/** A right that is useless, or fails halfway, without another one. */
export const RIGHT_NEEDS: Readonly<Record<string, readonly string[]>> = {
  "orders:create": ["orders:read"],
  "orders:update": ["orders:read"],
  "orders:export": ["orders:read"],
  "orders:request_cancel": ["orders:read"],
  // Both end in the order itself being changed.
  "orders:record_refusal": ["orders:read", "orders:update"],
  "orders:approve_cancel": ["orders:read", "orders:update"],
  "shipments:manage": ["shipments:read", "orders:read"],
  "customers:read_pii": ["customers:read"],
  "customers:read_phone_masked": ["customers:read"],
  "customers:update": ["customers:read"],
  "customers:export": ["customers:read"],
  "carts:read_contacts": ["orders:read"],
  "catalog:create": ["catalog:read"],
  "catalog:update": ["catalog:read"],
  "catalog:import": ["catalog:read"],
  "catalog:export": ["catalog:read"],
  "inventory:adjust": ["inventory:read"],
  "inventory:approve": ["inventory:read"],
  "inventory:count": ["inventory:read"],
  "inventory:export": ["inventory:read"],
  "inventory:putaway": ["inventory:read"],
  "inventory:receive": ["inventory:read"],
  "inventory:receive_transfer": ["inventory:read"],
  "inventory:transfer": ["inventory:read"],
  "warehouses:manage": ["warehouses:read"],
  "payments:record": ["payments:read"],
  "refunds:request": ["payments:read", "orders:read"],
  "refunds:approve": ["payments:read", "orders:read"],
  "purchasing:manage": ["purchasing:read"],
  "supplier_bills:submit": ["purchasing:read", "inventory:read"],
  "supplier_bills:review": ["reports:finance"],
  "supplier_bills:approve": ["reports:finance"],
  "supplier_payments:record": ["reports:finance"],
  "users:manage": ["users:read"],
  "manufacturing:plan": ["manufacturing:read"],
  "manufacturing:approve": ["manufacturing:read"],
  "manufacturing:execute": ["manufacturing:read"],
  "manufacturing:materials": ["manufacturing:read"],
};

/** What still has to be ticked for these rights to work. */
export function missingRights(rights: readonly string[]): string[] {
  const have = new Set(rights);
  return [...new Set(rights.flatMap((r) => RIGHT_NEEDS[r] ?? []))].filter((r) => !have.has(r)).sort();
}

/** What a change of rights gives and takes. */
export function rightsChange(before: readonly string[], after: readonly string[]): { added: string[]; removed: string[] } {
  const [b, a] = [new Set(before), new Set(after)];
  return { added: [...a].filter((r) => !b.has(r)).sort(), removed: [...b].filter((r) => !a.has(r)).sort() };
}

/** Ticking a right ticks what it needs; clearing one clears what needs it. */
export function toggleRight(rights: readonly string[], right: string): string[] {
  const out = new Set(rights);
  if (!out.has(right)) {
    out.add(right);
    for (let more = missingRights([...out]); more.length > 0; more = missingRights([...out])) more.forEach((r) => out.add(r));
  } else {
    out.delete(right);
    for (let gone = true; gone; ) {
      gone = false;
      for (const r of out) if ((RIGHT_NEEDS[r] ?? []).some((n) => !out.has(n))) { out.delete(r); gone = true; }
    }
  }
  return [...out].sort();
}
