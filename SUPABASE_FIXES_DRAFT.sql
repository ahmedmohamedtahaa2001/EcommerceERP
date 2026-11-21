-- DRAFT — NOT APPLIED. Review, then run in the Supabase SQL editor.
-- Fixes for the root app schema (SUPABASE_COMPLETE_SCHEMA.sql).
-- Scope: same-organization foreign keys, derived stock columns, uniqueness,
-- movement arithmetic check, and indexes on organization_id.
-- Nothing here touches RLS policies or data rows.
-- Run inside a transaction, and check each step with the verify queries at the end.

BEGIN;

-- 1. Same-organization keys: a composite foreign key needs a unique target.
ALTER TABLE public.roles
  ADD CONSTRAINT roles_id_org_key UNIQUE (id, organization_id);
ALTER TABLE public.warehouses
  ADD CONSTRAINT warehouses_id_org_key UNIQUE (id, organization_id);
ALTER TABLE public.products
  ADD CONSTRAINT products_id_org_key UNIQUE (id, organization_id);
ALTER TABLE public.inventory
  ADD CONSTRAINT inventory_id_org_key UNIQUE (id, organization_id);

-- 2. Remove the broken duplicate-named constraints (the dump lists each name twice).
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_same_org;
ALTER TABLE public.inventory DROP CONSTRAINT IF EXISTS inventory_product_same_org;
ALTER TABLE public.inventory DROP CONSTRAINT IF EXISTS inventory_warehouse_same_org;
ALTER TABLE public.stock_movements DROP CONSTRAINT IF EXISTS movement_inventory_same_org;

-- 3. Add the real same-organization foreign keys.
ALTER TABLE public.users
  ADD CONSTRAINT users_role_org_fkey
  FOREIGN KEY (role_id, organization_id) REFERENCES public.roles (id, organization_id);
ALTER TABLE public.inventory
  ADD CONSTRAINT inventory_product_org_fkey
  FOREIGN KEY (product_id, organization_id) REFERENCES public.products (id, organization_id);
ALTER TABLE public.inventory
  ADD CONSTRAINT inventory_warehouse_org_fkey
  FOREIGN KEY (warehouse_id, organization_id) REFERENCES public.warehouses (id, organization_id);
ALTER TABLE public.stock_movements
  ADD CONSTRAINT stock_movements_inventory_org_fkey
  FOREIGN KEY (inventory_id, organization_id) REFERENCES public.inventory (id, organization_id);

-- 4. Derived values must not go stale. DEFAULT expressions are evaluated once at insert.
ALTER TABLE public.inventory DROP COLUMN IF EXISTS quantity_available;
ALTER TABLE public.inventory
  ADD COLUMN quantity_available integer
  GENERATED ALWAYS AS (quantity_on_hand - quantity_reserved) STORED;

ALTER TABLE public.warehouses DROP COLUMN IF EXISTS utilization_percentage;
ALTER TABLE public.warehouses
  ADD COLUMN utilization_percentage numeric
  GENERATED ALWAYS AS (
    CASE WHEN capacity IS NOT NULL AND capacity > 0
         THEN round(current_utilization::numeric * 100 / capacity::numeric, 2)
         ELSE 0 END
  ) STORED;

-- 5. Uniqueness that the business needs per organization.
ALTER TABLE public.products
  ADD CONSTRAINT products_org_sku_key UNIQUE (organization_id, sku);

-- 6. Movement arithmetic. NOT VALID so existing rows are not checked now;
--    run VALIDATE CONSTRAINT after reviewing any violations.
ALTER TABLE public.stock_movements
  ADD CONSTRAINT stock_movements_arithmetic_chk
  CHECK (quantity_after = quantity_before + quantity_changed) NOT VALID;

-- 7. Indexes for the organization-scoped lookups the app runs.
CREATE INDEX IF NOT EXISTS users_org_idx ON public.users (organization_id);
CREATE INDEX IF NOT EXISTS roles_org_idx ON public.roles (organization_id);
CREATE INDEX IF NOT EXISTS products_org_idx ON public.products (organization_id);
CREATE INDEX IF NOT EXISTS warehouses_org_idx ON public.warehouses (organization_id);
CREATE INDEX IF NOT EXISTS inventory_org_idx ON public.inventory (organization_id);
CREATE INDEX IF NOT EXISTS inventory_product_wh_idx ON public.inventory (product_id, warehouse_id);
CREATE INDEX IF NOT EXISTS stock_movements_org_created_idx ON public.stock_movements (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_org_created_idx ON public.orders (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS customers_org_idx ON public.customers (organization_id);
CREATE INDEX IF NOT EXISTS audit_logs_org_created_idx ON public.audit_logs (organization_id, created_at DESC);

-- Verify before COMMIT:
--   select conname from pg_constraint where conrelid = 'public.users'::regclass;
--   select quantity_available from public.inventory limit 1;
--   select count(*) from public.stock_movements where quantity_after <> quantity_before + quantity_changed;  -- should be 0 before VALIDATE
COMMIT;
