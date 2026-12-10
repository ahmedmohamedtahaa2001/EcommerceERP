-- Every imported Shopify order is checked once against Shopify by id, so
-- orders imported before SATURN kept order dates (they show their import
-- time) take the time the customer placed them, plus Shopify's money and
-- status. Null = not checked yet.
alter table shopify_order_imports add column if not exists facts_checked_at timestamptz;
create index if not exists shopify_order_imports_unchecked_idx
  on shopify_order_imports (organization_id, received_at)
  where status = 'imported' and facts_checked_at is null;
