-- Incremental Shopify product pulls.
--
-- The product sync used to list the whole Shopify catalog on every run,
-- including the run ~20 s after any edit. It now pulls only products changed
-- since `products_pulled_at`, and lists everything (archiving products
-- deleted in Shopify) when `products_full_at` is over a day old.

alter table shopify_connections
  add column products_pulled_at timestamptz,
  add column products_full_at   timestamptz;
