-- What Meta says about this business's WhatsApp message templates (G25).
-- One row per business: Meta's last full answer, for one WhatsApp account,
-- with its time. SATURN only reads the list; it never creates or changes a
-- template. No row, another account or an old row means "not checked", never
-- "approved". Additive.
-- Going back: drop table message_template_lists.

set local lock_timeout = '5s';

create table if not exists message_template_lists (
  organization_id uuid primary key references organizations(id) on delete cascade,
  account_id text not null check (length(account_id) between 1 and 100),
  templates jsonb not null check (jsonb_typeof(templates) = 'array'),
  checked_at timestamptz not null default now(),
  checked_by uuid references users(id) on delete set null
);
alter table message_template_lists enable row level security;
revoke all on message_template_lists from public, anon, authenticated, ops_app;
grant select, insert, update on message_template_lists to ops_app;
drop policy if exists message_template_lists_read on message_template_lists;
create policy message_template_lists_read on message_template_lists for select
  using (organization_id = any ((select app_perm_orgs('settings:manage'))::uuid[]));
drop policy if exists message_template_lists_insert on message_template_lists;
create policy message_template_lists_insert on message_template_lists for insert
  with check (organization_id = any ((select app_perm_orgs('settings:manage'))::uuid[]));
drop policy if exists message_template_lists_update on message_template_lists;
create policy message_template_lists_update on message_template_lists for update
  using (organization_id = any ((select app_perm_orgs('settings:manage'))::uuid[]))
  with check (organization_id = any ((select app_perm_orgs('settings:manage'))::uuid[]));
