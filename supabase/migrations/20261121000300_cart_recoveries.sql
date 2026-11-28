-- =============================================================================
-- Abandoned-cart recovery (Shopify → WhatsApp).
--
-- One row per Shopify abandoned checkout. SATURN pulls them from the Shopify
-- Admin API (POST /v1/cart-recovery/run, called by n8n on a schedule), sends
-- up to two WhatsApp reminders (1 h, then 24 h by default), and marks the row
-- recovered when the checkout is completed or the same phone places an order.
--
--   pending    waiting for its first reminder
--   sent       reminded at least once; a follow-up may still be due
--   recovered  the customer completed the purchase
--   skipped    never messaged (opted out, no phone, …) — see skip_reason
--   expired    all reminders sent, no purchase
-- =============================================================================

create table cart_recoveries (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references organizations(id) on delete cascade,
  shopify_checkout_id text not null,
  customer_name       text,
  phone               text,
  items               jsonb not null default '[]'::jsonb,
  total_amount        numeric(14,2) not null default 0,
  currency            text not null default 'EGP',
  recovery_url        text,
  abandoned_at        timestamptz not null,
  status              text not null default 'pending'
                        check (status in ('pending', 'sent', 'recovered', 'skipped', 'expired')),
  sends               integer not null default 0 check (sends >= 0),
  last_sent_at        timestamptz,
  last_channel        text,
  skip_reason         text,
  last_error          text,
  recovered_at        timestamptz,
  recovered_order_id  uuid references orders(id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (organization_id, shopify_checkout_id)
);
create index cart_recoveries_due_idx on cart_recoveries (organization_id, status, abandoned_at)
  where status in ('pending', 'sent');
create index cart_recoveries_recent_idx on cart_recoveries (organization_id, abandoned_at desc);

alter table cart_recoveries enable row level security;
create policy cart_recoveries_read on cart_recoveries for select
  using (app_has_perm(organization_id, 'orders:read'));
create policy cart_recoveries_write on cart_recoveries for insert
  with check (app_has_perm(organization_id, 'orders:update'));
create policy cart_recoveries_update on cart_recoveries for update
  using (app_has_perm(organization_id, 'orders:update'))
  with check (app_has_perm(organization_id, 'orders:update'));

revoke all on cart_recoveries from public, anon, authenticated;
grant select, insert, update on cart_recoveries to ops_app;
