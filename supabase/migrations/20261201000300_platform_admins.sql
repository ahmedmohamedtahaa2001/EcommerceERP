-- Platform administrators and store links only they can change.
--
-- A platform administrator (super admin) belongs to no business. They create
-- each business, its first accounts, and the Shopify store it is linked to
-- (domain, webhook secret, Admin API credentials). People inside a business
-- can see which store they are linked to, but cannot link, unlink or change
-- it. The API enforces that; the trigger below enforces it again here, so a
-- bug in a route cannot let a member rewrite the store credentials.

create table platform_admins (
  user_id    uuid primary key references users(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- Read and written only by the API in the service context (no signed-in
-- user) and by `pnpm bootstrap:super-admin`. With RLS on and no policy, the
-- app role sees no rows even if a grant slips in.
alter table platform_admins enable row level security;
revoke all on platform_admins from public;
revoke all on platform_admins from ops_app;

-- Members (connections acting as `ops_app` with user claims) may still write
-- the bookkeeping columns: the renewed access token, test results, sync
-- marks. The link and its credentials are for the service context only.
-- security definer like the other guard triggers: `ops_app` may not call
-- app_is_privileged_context() itself.
create or replace function trg_shopify_connections_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if app_is_privileged_context() then
    return coalesce(new, old);
  end if;
  if tg_op in ('INSERT', 'DELETE') then
    raise exception 'Only the platform administrator can link or unlink a store.'
      using errcode = '42501';
  end if;
  if new.organization_id is distinct from old.organization_id
     or new.shop_domain    is distinct from old.shop_domain
     or new.webhook_secret is distinct from old.webhook_secret
     or new.active         is distinct from old.active
     or new.auth_type      is distinct from old.auth_type
     or new.client_id      is distinct from old.client_id
     or new.client_secret  is distinct from old.client_secret
     or new.admin_token    is distinct from old.admin_token then
    raise exception 'Only the platform administrator can change the store link.'
      using errcode = '42501';
  end if;
  return new;
end $$;

revoke execute on function trg_shopify_connections_guard() from public;

create trigger shopify_connections_guard
  before insert or update or delete on shopify_connections
  for each row execute function trg_shopify_connections_guard();
