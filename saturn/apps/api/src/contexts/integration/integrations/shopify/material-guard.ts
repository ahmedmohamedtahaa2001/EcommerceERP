/**
 * Factory materials (fabric, thread, trims…) are SATURN inventory items that
 * are never part of the Shopify store. Their products have kind 'material'
 * and their SKUs start with "MAT-" (both enforced by the database,
 * migration 20261215000100). These pure rules keep the sync away from them:
 * a material is never pushed, and a Shopify variant with a reserved SKU is
 * set aside instead of being matched to a material.
 */

import { isMaterialSku } from "@saturn/domain";

export { isMaterialSku, MATERIAL_SKU_PREFIX } from "@saturn/domain";

/** True when a SATURN product may be sent to Shopify (materials never are). */
export function mayPushProductKind(kind: string | null | undefined): boolean {
  return kind !== "material";
}

/** Splits a Shopify product's variants into those the pull may use and those whose SKU is reserved. */
export function splitReservedSkus<V extends { sku: string }>(variants: readonly V[]): { usable: V[]; reserved: V[] } {
  const usable: V[] = [];
  const reserved: V[] = [];
  for (const v of variants) (isMaterialSku(v.sku) ? reserved : usable).push(v);
  return { usable, reserved };
}
