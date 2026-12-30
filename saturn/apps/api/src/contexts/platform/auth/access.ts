import type { AccessPolicy, Permission } from "@saturn/domain";
import type { PhoneAccess } from "@saturn/shared";

import type { Principal } from "./context";
import { principalCan } from "./context";
import { ForbiddenError } from "./errors";

/**
 * The approved access policy in one place (G02). Every sensitive decision is
 * asked here, never by role name. Where the business is still on "current",
 * each question answers what SATURN did before, so nothing changes until the
 * owner switches. Remove the "current" branches once every business has.
 */
export const policyOf = (principal: Principal): AccessPolicy =>
  (principal.kind === "user" ? principal.user.accessPolicy : principal.apiKey.accessPolicy) ?? "current";

/** Under "current" the broad right counts; under "approved" the exact one. */
export const allowed = (principal: Principal, exact: Permission, before: Permission): boolean =>
  principalCan(principal, policyOf(principal) === "approved" ? exact : before);

/** Customers' phones; `cart` for the contacts of abandoned carts. */
export function phoneAccess(principal: Principal, of: "customer" | "cart" = "customer"): PhoneAccess {
  if (policyOf(principal) === "current") return "full";
  if (principalCan(principal, of === "cart" ? "carts:contacts" : "customers:phones")) return "full";
  return principalCan(principal, "customers:phones_masked") ? "masked" : "none";
}

/** Answers that hold no customer's phone: the business's own numbers, suppliers and staff. */
const NO_CUSTOMERS = /^\/v1\/(auth|users|company|settings|connections|platform|suppliers|purchase-orders|finance\/supplier|supplier-bills|locations|manufacturing|openapi|message-templates|access-policy)(\/|\.|\?|$)/;

/** How the phones in this answer are shown to this caller. */
export function phoneAccessFor(principal: Principal, url: string): PhoneAccess {
  if (NO_CUSTOMERS.test(url)) return "full";
  return phoneAccess(principal, url.startsWith("/v1/cart-recovery") ? "cart" : "customer");
}

/** Roles, rights and the access rules: only a signed-in person who manages roles, the owner. Never a program. */
export function requireRoleManager(principal: Principal): void {
  if (principal.kind !== "user" || !principalCan(principal, "roles:manage")) throw new ForbiddenError("roles:manage");
}
