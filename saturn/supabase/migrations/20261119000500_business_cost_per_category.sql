-- One amount per cost category per month (set, not appended): makes the
-- "monthly costs" screen an idempotent PUT, as in Bosla's quick-add model.
create unique index business_costs_month_category_key
  on business_costs (organization_id, period_month, category);
