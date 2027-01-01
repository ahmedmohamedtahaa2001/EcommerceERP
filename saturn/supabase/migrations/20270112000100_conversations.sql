-- The Inbox: customers' conversations. One thread per business and contact,
-- with every message in and out. docs/architecture/inbox.md.
--
-- Safe while the program from before still runs: it writes `conversations`
-- only with a customer and a channel, which stays allowed, and knows nothing
-- of the new table.
--
-- Going back: put the program back first; it works on this schema. To take the
-- schema back too (this deletes the threads):
--   drop function conversation_refresh(uuid, uuid), conversation_lost_done(uuid, uuid, bigint), conversation_order(uuid, uuid), trg_event_conversation(), trg_event_conversation_message() cascade;
--   alter table ticket_messages drop column conversation_message_id;
--   alter table inbound_messages drop column reader;
--   drop table conversation_messages;
--   delete from conversations where contact_key is not null;
--   alter table conversations drop column contact_key, drop column contact_phone, drop column contact_name, drop column linked_by_hand,
--     drop column status, drop column assigned_to, drop column last_inbound_at, drop column read_seq, drop column settled_seq,
--     drop column waiting_since, drop column unread_count, alter column customer_id set not null, alter column channel_id set not null;
-- Flows that use the new start or step are paused first:
--   update flows set status = 'paused' where id in (select f.id from flows f join flow_versions v on v.flow_id = f.id, jsonb_array_elements(v.graph -> 'nodes') n
--    where n ->> 'kind' = 'hand_over' or n #>> '{config,type}' = 'customer_waiting');

set local lock_timeout = '5s';

alter table conversations alter column customer_id drop not null;
alter table conversations alter column channel_id drop not null;
alter table conversations
  -- "+2010…", or "wa:<id>" when WhatsApp names the person by an id only.
  add column if not exists contact_key text check (char_length(contact_key) between 1 and 220),
  add column if not exists contact_phone text check (contact_phone ~ '^\+[0-9]{6,15}$'),
  -- The name the person gave themselves in WhatsApp.
  add column if not exists contact_name text check (char_length(contact_name) <= 200),
  -- A person chose the customer, or chose none: the number does not decide any more.
  add column if not exists linked_by_hand boolean not null default false,
  add column if not exists status text not null default 'open' check (status in ('open', 'closed')),
  add column if not exists assigned_to uuid references users(id) on delete set null,
  add column if not exists last_inbound_at timestamptz,
  -- Everything up to here was opened by someone, and was dealt with by hand.
  add column if not exists read_seq bigint not null default 0,
  add column if not exists settled_seq bigint not null default 0,
  -- Worked out by conversation_refresh, never set by hand.
  add column if not exists waiting_since timestamptz,
  add column if not exists unread_count integer not null default 0;
create unique index if not exists conversations_contact_key on conversations (organization_id, contact_key) where contact_key is not null;
create index if not exists conversations_list_idx on conversations (organization_id, last_message_at desc, id desc) where contact_key is not null;
create index if not exists conversations_waiting_idx on conversations (organization_id, waiting_since) where waiting_since is not null;

create table conversation_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  seq bigint generated always as identity,
  direction text not null check (direction in ('in', 'out', 'note')),
  channel text check (channel in ('whatsapp', 'sms')),
  kind text not null check (kind in ('text', 'button', 'template', 'image', 'audio', 'video', 'document', 'sticker', 'location', 'contacts', 'reaction', 'other', 'note', 'handover')),
  body text check (char_length(body) <= 8000),
  -- A customer's file at the provider: {id, mime, name}. Fetched when somebody opens it.
  file jsonb,
  -- The approved template it was sent with: {name, params}. Kept to try again.
  template jsonb,
  sender text not null check (sender in ('customer', 'person', 'automation')),
  author_id uuid references users(id) on delete set null,
  provider_message_id text check (char_length(provider_message_id) <= 300),
  -- Who asks again with the same one gets the same message.
  request_id text check (char_length(request_id) between 1 and 200),
  -- The provider's number of the message it answers.
  answers_to text,
  -- Ours. What became of it after "accepted" is in message_deliveries.
  status text check (status in ('sending', 'accepted', 'failed', 'uncertain')),
  error_code text,
  error_detail text,
  retry_of uuid references conversation_messages(id) on delete set null,
  -- A person's answer: everything up to here had been seen when it was written.
  settles bigint,
  -- A person's answer that did not get through, or perhaps not, since when. Empty again once somebody sent
  -- it again, answered after that, or marked the chat as done.
  unsent_since timestamptz,
  -- A customer's: who read it. "needs_person": nobody did.
  handled text check (handled in ('reading', 'flow', 'confirmation', 'opt_out', 'none', 'needs_person')),
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  check ((direction = 'out') = (status is not null)),
  check (direction <> 'in' or (sender = 'customer' and handled is not null))
);
create index conversation_messages_thread_idx on conversation_messages (conversation_id, seq desc);
create unique index conversation_messages_provider_key on conversation_messages (organization_id, channel, provider_message_id) where provider_message_id is not null;
create unique index conversation_messages_request_key on conversation_messages (organization_id, request_id) where request_id is not null;
create unique index conversation_messages_retry_key on conversation_messages (retry_of) where retry_of is not null;
create index conversation_messages_for_person_idx on conversation_messages (conversation_id, seq) where handled = 'needs_person';
create index conversation_messages_unsent_idx on conversation_messages (conversation_id) where unsent_since is not null;
create index conversation_messages_settles_idx on conversation_messages (conversation_id) where settles is not null;
create index conversation_messages_unfinished_idx on conversation_messages (created_at) where status = 'sending' or handled = 'reading';
create index conversation_messages_age_idx on conversation_messages (organization_id, created_at) where body is not null or file is not null;

alter table conversation_messages enable row level security;
revoke all on conversation_messages from public, anon, authenticated, ops_app;
grant select, insert on conversation_messages to ops_app;
create policy conversation_messages_read on conversation_messages for select
  using (organization_id = any ((select app_perm_orgs('customers:read'))::uuid[]));
-- People add their own notes and answers, which start as "sending". The rest is the server's.
create policy conversation_messages_insert on conversation_messages for insert
  with check (organization_id = any ((select app_perm_orgs('customers:update'))::uuid[])
    and direction in ('out', 'note') and sender = 'person' and author_id = (select app_session_user()) and handled is null
    and provider_message_id is null and unsent_since is null and coalesce(status, 'sending') = 'sending' and kind in ('text', 'template', 'note')
    and exists (select 1 from conversations c where c.id = conversation_id and c.organization_id = conversation_messages.organization_id));

-- Who read a customer's message in the end: a copy of it must not be given to a person again.
alter table inbound_messages add column if not exists reader text check (reader in ('flow', 'confirmation', 'opt_out', 'nobody'));

alter table ticket_messages add column if not exists conversation_message_id uuid references conversation_messages(id) on delete set null;
create index if not exists ticket_messages_conversation_idx on ticket_messages (conversation_message_id) where conversation_message_id is not null;

-- Who waits, worked out from the messages. It changes nothing that is not so.
create or replace function conversation_refresh(p_org uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  c conversations%rowtype;
  v_settled bigint;
  v_since timestamptz;
  v_unread integer;
begin
  select * into c from conversations where id = p_id and organization_id = p_org for update;
  if not found then return; end if;
  -- An answer counts while the provider has it; one that failed, also later, does not.
  select greatest(c.settled_seq, coalesce(max(m.settles), 0)) into v_settled
    from conversation_messages m
   where m.conversation_id = p_id and m.settles is not null and m.status = 'accepted'
     and not exists (select 1 from message_deliveries d where d.organization_id = p_org and d.channel = m.channel
                        and d.provider_message_id = m.provider_message_id and d.status = 'failed');
  select min(m.occurred_at), count(*) filter (where m.seq > c.read_seq) into v_since, v_unread
    from conversation_messages m where m.conversation_id = p_id and m.handled = 'needs_person' and m.seq > v_settled;
  -- An answer that got lost waits by itself: an earlier short one, or a close, may already have settled the question.
  select least(v_since, min(m.occurred_at)) into v_since from conversation_messages m where m.conversation_id = p_id and m.unsent_since is not null;
  update conversations set waiting_since = v_since, unread_count = v_unread, status = case when v_since is null then c.status else 'open' end
   where id = p_id and (waiting_since, unread_count) is distinct from (v_since, v_unread) or (id = p_id and v_since is not null and c.status = 'closed');
end $$;
revoke all on function conversation_refresh(uuid, uuid) from public, anon, authenticated;
grant execute on function conversation_refresh(uuid, uuid) to ops_app;

-- A person marks the chat as done up to here: lost answers they have seen need nobody any more. People can't change messages themselves.
create or replace function conversation_lost_done(p_org uuid, p_id uuid, p_up_to bigint) returns void
language sql security definer set search_path = public as $$
  update conversation_messages set unsent_since = null
   where organization_id = p_org and conversation_id = p_id and unsent_since is not null and seq <= p_up_to
     and p_org = any (app_perm_orgs('customers:update'));
$$;
revoke all on function conversation_lost_done(uuid, uuid, bigint) from public, anon, authenticated;
grant execute on function conversation_lost_done(uuid, uuid, bigint) to ops_app;

-- The one order a chat can be about: the customer's only order that is not over.
create or replace function conversation_order(p_org uuid, p_customer uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select case when count(*) = 1 then (array_agg(id))[1] end from (
    select id from orders where organization_id = p_org and customer_id = p_customer
       and status not in ('delivered', 'closed', 'returned_to_sender', 'cancelled') limit 2) o;
$$;
revoke all on function conversation_order(uuid, uuid) from public, anon, authenticated;
grant execute on function conversation_order(uuid, uuid) to ops_app;

-- Ids and states only; never the words, the name or the number.
create or replace function trg_event_conversation() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_order uuid;
  v_last record;
begin
  if new.contact_key is null then return new; end if;
  v_order := conversation_order(new.organization_id, new.customer_id);
  if old.waiting_since is null and new.waiting_since is not null then
    select kind, channel into v_last from conversation_messages where conversation_id = new.id and handled = 'needs_person' order by seq desc limit 1;
    perform emit_domain_event(new.organization_id, 'conversation.waiting', 'support', 'conversation', new.id, v_order,
      jsonb_build_object('channel', coalesce(v_last.channel, 'whatsapp'), 'why', case
        when exists (select 1 from conversation_messages where conversation_id = new.id and unsent_since is not null) then 'answer_failed'
        when v_last.kind = 'handover' then 'handed_over' else 'message' end));
  end if;
  if old.status is distinct from new.status then
    perform emit_domain_event(new.organization_id, 'conversation.status_changed', 'support', 'conversation', new.id, v_order, jsonb_build_object('from', old.status, 'to', new.status));
  end if;
  if old.assigned_to is distinct from new.assigned_to and new.assigned_to is not null then
    perform emit_domain_event(new.organization_id, 'conversation.assigned', 'support', 'conversation', new.id, v_order, jsonb_build_object('userId', new.assigned_to));
  end if;
  return new;
end $$;
create trigger event_conversation after update of waiting_since, status, assigned_to on conversations for each row execute function trg_event_conversation();

create or replace function trg_event_conversation_message() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_customer uuid;
begin
  select customer_id into v_customer from conversations where id = new.conversation_id;
  perform emit_domain_event(new.organization_id, case new.status when 'accepted' then 'conversation.answered' else 'conversation.message_failed' end, 'support', 'conversation', new.conversation_id,
    conversation_order(new.organization_id, v_customer), jsonb_build_object('channel', new.channel), new.id);
  return new;
end $$;
create trigger event_conversation_message after update of status on conversation_messages for each row
  when (new.sender = 'person' and old.status is distinct from new.status and new.status in ('accepted', 'failed')) execute function trg_event_conversation_message();
revoke all on function trg_event_conversation(), trg_event_conversation_message() from public, anon, authenticated, ops_app;
