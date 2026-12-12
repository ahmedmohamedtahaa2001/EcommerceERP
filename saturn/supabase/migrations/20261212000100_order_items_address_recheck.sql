-- Orders edited in Shopify after SATURN imported them (items swapped or
-- removed, address corrected) kept their first version. The sync now takes
-- Shopify's current items and address when it re-reads an order, so every
-- imported order is read again once, by id, through the existing re-check.
update shopify_order_imports
   set facts_checked_at = null
 where status = 'imported' and order_id is not null;
