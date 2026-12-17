-- Fast "contains" search (ILIKE '%text%') for the order, customer and product
-- search boxes. A plain b-tree index cannot serve a leading wildcard, so
-- every search read the whole table; trigram GIN indexes can.
--
-- Additive only. On Supabase pg_trgm lives in the `extensions` schema; the
-- operator class is looked up wherever the extension is installed, so this
-- runs the same on Supabase and on plain Postgres (local, CI).
--
-- Size today (one store) makes a normal CREATE INDEX quick. For a much larger
-- table, build the same indexes with CREATE INDEX CONCURRENTLY by hand first;
-- "if not exists" then makes this migration a no-op.

do $$
declare
  ext_schema text;
  target record;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_trgm') then
    if exists (select 1 from pg_namespace where nspname = 'extensions') then
      create extension pg_trgm with schema extensions;
    else
      create extension pg_trgm;
    end if;
  end if;
  select n.nspname into ext_schema
    from pg_extension e join pg_namespace n on n.oid = e.extnamespace
   where e.extname = 'pg_trgm';

  for target in
    select * from (values
      ('orders_order_number_trgm_idx',   'orders',      'order_number'),
      ('customers_full_name_trgm_idx',   'customers',   'full_name'),
      ('customers_email_trgm_idx',       'customers',   'email'),
      ('customers_phone_trgm_idx',       'customers',   'phone'),
      ('products_name_en_trgm_idx',      'products',    'name_en'),
      ('products_name_ar_trgm_idx',      'products',    'name_ar'),
      ('variants_sku_trgm_idx',          'variants',    'sku'),
      ('variants_barcode_trgm_idx',      'variants',    'barcode'),
      ('order_lines_sku_trgm_idx',       'order_lines', 'sku')
    ) as t(index_name, table_name, column_name)
  loop
    execute format(
      'create index if not exists %I on public.%I using gin (%I %I.gin_trgm_ops)',
      target.index_name, target.table_name, target.column_name, ext_schema
    );
  end loop;
end
$$;
