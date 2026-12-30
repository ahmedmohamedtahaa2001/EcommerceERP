-- Limits checked on a timer (G07). One row per business and check remembers
-- whether the limit is broken now, so one problem raises one alert, and the
-- alert closes by itself when the problem is gone. The limits themselves are a
-- business setting (tenant_settings, key alert_checks). Additive.
-- Going back: drop the table; the two columns can stay.

set local lock_timeout = '5s';

alter table alerts add column if not exists resolved_at timestamptz;
-- The numbers of the message, so each screen can say it in its own language.
alter table alerts add column if not exists params jsonb;

create table if not exists alert_checks (
  organization_id uuid not null references organizations(id) on delete cascade,
  check_key text not null check (check_key ~ '^[a-z_]{2,40}$'),
  value bigint not null default 0,
  breached_since timestamptz,
  alert_id uuid references alerts(id) on delete set null,
  checked_at timestamptz not null default now(),
  primary key (organization_id, check_key)
);
alter table alert_checks enable row level security;
revoke all on alert_checks from public, anon, authenticated, ops_app;
drop policy if exists alert_checks_read on alert_checks;
create policy alert_checks_read on alert_checks for select using (organization_id = any ((select app_perm_orgs('orders:read'))::uuid[]));
drop policy if exists alert_checks_insert on alert_checks;
create policy alert_checks_insert on alert_checks for insert with check (organization_id = any ((select app_perm_orgs('settings:manage'))::uuid[]));
drop policy if exists alert_checks_update on alert_checks;
create policy alert_checks_update on alert_checks for update
  using (organization_id = any ((select app_perm_orgs('settings:manage'))::uuid[]))
  with check (organization_id = any ((select app_perm_orgs('settings:manage'))::uuid[]));
grant select, insert, update on alert_checks to ops_app;
