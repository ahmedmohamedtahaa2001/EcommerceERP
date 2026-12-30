-- Order tags and saved views (G11). A tag groups orders without inventing a new
-- status; it changes nothing else and is not sent to Shopify. A saved view is
-- a named set of list filters, private to its owner unless a manager shares it.
-- Additive. Going back: drop the three tables.

set local lock_timeout = '5s';

create table if not exists tags (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  tone text not null default 'neutral' check (tone in ('neutral', 'primary', 'secondary', 'success', 'warning', 'alert', 'info')),
  -- Archived: stays on the orders that carry it, can't be added to others.
  archived_at timestamptz,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists tags_name on tags (organization_id, lower(btrim(name)));

create table if not exists order_tags (
  order_id uuid not null references orders(id) on delete cascade,
  tag_id uuid not null references tags(id) on delete cascade,
  organization_id uuid not null references organizations(id) on delete cascade,
  added_by uuid references users(id) on delete set null,
  added_at timestamptz not null default now(),
  primary key (order_id, tag_id)
);
create index if not exists order_tags_tag_idx on order_tags (organization_id, tag_id);

create table if not exists saved_views (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  owner_id uuid not null references users(id) on delete cascade,
  screen text not null check (screen in ('orders')),
  name text not null check (char_length(btrim(name)) between 1 and 60),
  query text not null check (char_length(query) between 1 and 1000),
  shared boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists saved_views_name on saved_views (organization_id, owner_id, screen, lower(btrim(name)));
create index if not exists saved_views_org_idx on saved_views (organization_id, screen);

do $$
declare t text;
begin
  foreach t in array array['tags', 'order_tags', 'saved_views'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from public, anon, authenticated, ops_app', t);
  end loop;
end $$;

-- The list of tags belongs to whoever leads the team.
drop policy if exists tags_read on tags;
create policy tags_read on tags for select using (organization_id = any ((select app_perm_orgs('orders:read'))::uuid[]));
drop policy if exists tags_insert on tags;
create policy tags_insert on tags for insert with check (organization_id = any ((select app_perm_orgs('users:manage'))::uuid[]));
drop policy if exists tags_update on tags;
create policy tags_update on tags for update
  using (organization_id = any ((select app_perm_orgs('users:manage'))::uuid[]))
  with check (organization_id = any ((select app_perm_orgs('users:manage'))::uuid[]));
grant select, insert on tags to ops_app;
grant update (name, tone, archived_at) on tags to ops_app;

drop policy if exists order_tags_read on order_tags;
create policy order_tags_read on order_tags for select using (organization_id = any ((select app_perm_orgs('orders:read'))::uuid[]));
drop policy if exists order_tags_insert on order_tags;
create policy order_tags_insert on order_tags for insert with check (organization_id = any ((select app_perm_orgs('orders:update'))::uuid[]));
drop policy if exists order_tags_delete on order_tags;
create policy order_tags_delete on order_tags for delete using (organization_id = any ((select app_perm_orgs('orders:update'))::uuid[]));
grant select, insert, delete on order_tags to ops_app;

drop policy if exists saved_views_read on saved_views;
create policy saved_views_read on saved_views for select
  using (organization_id = any ((select app_perm_orgs('orders:read'))::uuid[])
         and (shared or owner_id = (select app_session_user())));
drop policy if exists saved_views_insert on saved_views;
create policy saved_views_insert on saved_views for insert
  with check (organization_id = any ((select app_perm_orgs('orders:read'))::uuid[])
              and owner_id = (select app_session_user())
              and (not shared or organization_id = any ((select app_perm_orgs('users:manage'))::uuid[])));
drop policy if exists saved_views_delete on saved_views;
create policy saved_views_delete on saved_views for delete
  using (organization_id = any ((select app_perm_orgs('orders:read'))::uuid[])
         and (owner_id = (select app_session_user())
              or (shared and organization_id = any ((select app_perm_orgs('users:manage'))::uuid[]))));
grant select, insert, delete on saved_views to ops_app;
