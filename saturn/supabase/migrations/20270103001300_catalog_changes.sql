-- What changed on a product, from what to what, when and by whom (G33).
-- Written by triggers, so every way of changing a product is covered: the
-- screen, a file import, a bulk edit, the Shopify sync, a program. Only a
-- value that really changed is written, and a new product writes nothing.
-- Stock has its ledger and costs their own dated rows; they are not repeated
-- here. Additive. Rows older than 90 days are deleted daily.
-- Going back: drop the two triggers, the function and the table.

set local lock_timeout = '5s';

create table if not exists catalog_changes (
  id bigint generated always as identity primary key,
  organization_id uuid not null references organizations(id) on delete cascade,
  product_id uuid not null references products(id) on delete cascade,
  -- Kept as text: the variant may be gone later.
  variant_id uuid,
  sku text,
  field text not null,
  old_value text,
  new_value text,
  currency text,
  source text not null check (source in ('person', 'shopify', 'program')),
  changed_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists catalog_changes_product_idx on catalog_changes (product_id, id desc);
create index if not exists catalog_changes_age_idx on catalog_changes (created_at);

alter table catalog_changes enable row level security;
revoke all on catalog_changes from public, anon, authenticated, ops_app;
drop policy if exists catalog_changes_read on catalog_changes;
create policy catalog_changes_read on catalog_changes for select
  using (organization_id = any ((select app_perm_orgs('catalog:read'))::uuid[]));
grant select on catalog_changes to ops_app;

create or replace function record_catalog_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  before jsonb := to_jsonb(old);
  after jsonb := to_jsonb(new);
  is_variant boolean := tg_table_name = 'variants';
  who uuid := app_session_user();
  -- The sync says so itself, for its own transaction only.
  origin text := case when current_setting('app.change_source', true) = 'shopify' then 'shopify'
                      when who is not null then 'person' else 'program' end;
  f text;
begin
  foreach f in array tg_argv loop
    continue when (before -> f) is not distinct from (after -> f);
    insert into catalog_changes (organization_id, product_id, variant_id, sku, field, old_value, new_value, currency, source, changed_by)
    values (
      new.organization_id,
      case when is_variant then (after ->> 'product_id')::uuid else new.id end,
      case when is_variant then new.id end,
      case when is_variant then after ->> 'sku' end,
      f,
      -- Pictures are only "changed": a list of addresses tells a person nothing.
      case when f <> 'images' then left(before ->> f, 300) end,
      case when f <> 'images' then left(after ->> f, 300) end,
      case when is_variant then after ->> 'currency' end,
      origin,
      case when origin = 'person' then who end);
  end loop;
  return null;
end $$;
revoke all on function record_catalog_change() from public, anon, authenticated;

drop trigger if exists record_product_change on products;
create trigger record_product_change after update on products
  for each row when (old.* is distinct from new.*)
  execute function record_catalog_change('name_ar', 'name_en', 'status', 'category', 'brand', 'tags', 'description_ar', 'description_en', 'images');
drop trigger if exists record_variant_change on variants;
create trigger record_variant_change after update on variants
  for each row when (old.* is distinct from new.*)
  execute function record_catalog_change('sku', 'price_minor', 'compare_at_price_minor', 'currency', 'barcode', 'weight_grams', 'attributes');
