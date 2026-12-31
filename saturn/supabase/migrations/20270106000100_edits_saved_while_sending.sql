-- A person's edit of a record whose earlier edit is being sent to Shopify at
-- that moment must not be lost.
--
-- Before: there is one open row per record, and a new edit left a waiting row
-- untouched. The sender then closed that row when the *older* value had
-- arrived, and the next read from Shopify put the old address or items back.
-- Now a new edit always touches the row. The sender closes a row only if it
-- is still as it was read (its xmin), so the newer edit stays and is sent.
set local lock_timeout = '5s';

create or replace function queue_shopify_write(
  p_org uuid, p_kind text, p_entity uuid, p_detail jsonb, p_by uuid
) returns void
language plpgsql security definer set search_path = public as $$
begin
  -- Only stores linked to Shopify have anything to send.
  if not exists (select 1 from shopify_connections
                  where organization_id = p_org and active and auth_type is not null) then
    return;
  end if;
  if p_kind = 'stock' then
    insert into shopify_pending_writes (organization_id, kind, entity_id, detail, requested_by)
    values (p_org, p_kind, p_entity, coalesce(p_detail, '{}'::jsonb), p_by);
  else
    insert into shopify_pending_writes (organization_id, kind, entity_id, detail, requested_by)
    values (p_org, p_kind, p_entity, coalesce(p_detail, '{}'::jsonb), p_by)
    on conflict (organization_id, kind, entity_id) where done_at is null and kind <> 'stock'
    do update set status = 'pending', attempts = 0, next_attempt_at = null,
                  requested_by = excluded.requested_by;
  end if;
end $$;
revoke execute on function queue_shopify_write(uuid, text, uuid, jsonb, uuid) from public, anon, authenticated;

-- Stock edits tried by an older SATURN: Shopify may have carried one out
-- without its answer arriving, and nobody wrote down when it was sent. So none
-- of them is sent again by itself: a person is asked to compare the numbers.
update shopify_pending_writes
   set detail = detail || jsonb_build_object('sent_at', '1970-01-01T00:00:00.000Z')
 where kind = 'stock' and done_at is null and attempts > 0 and not detail ? 'sent_at';
