-- Shopify app lifecycle: uninstall and reinstall.
--
-- When the store owner removes SATURN's app from Shopify, Shopify sends the
-- `app/uninstalled` webhook. SATURN then switches the store link off
-- (`active = false`, which every sync, token lookup and webhook check
-- already requires), forgets the access tokens Shopify has just revoked, and
-- records when it happened. Products, orders, customers, stock and history
-- are never touched. The super administrator re-saves the link to reinstall;
-- Shopify checks the credentials first, then the link is active again.
--
--   uninstalled_at  when Shopify said the app was removed (null: installed)
--   linked_at       when the super administrator last saved the link with
--                   credentials Shopify accepted. An uninstall webhook
--                   triggered before this time is a late or replayed
--                   delivery from an earlier install and is ignored.
--
-- Additive only: old code ignores both columns.

alter table shopify_connections
  add column if not exists uninstalled_at timestamptz,
  add column if not exists linked_at      timestamptz;

-- Existing links were verified when saved; their last check is the best
-- "linked since" we know.
update shopify_connections
   set linked_at = coalesce(last_test_at, updated_at, created_at)
 where linked_at is null and auth_type is not null;

-- The lifecycle columns belong to the link, so, like `active`, only the
-- service context (webhooks, the platform administrator) may change them.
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
     or new.admin_token    is distinct from old.admin_token
     or new.uninstalled_at is distinct from old.uninstalled_at
     or new.linked_at      is distinct from old.linked_at then
    raise exception 'Only the platform administrator can change the store link.'
      using errcode = '42501';
  end if;
  return new;
end $$;

revoke execute on function trg_shopify_connections_guard() from public;
