-- ROLLBACK of 20270113000100_whatsapp_providers.sql
-- LOSES: messages waiting in the outbox, all stored WhatsApp webhooks (also those given up as dead), what numbered answers stand for, how each
-- connection stood, which provider carried a message, and OpenWA connections with
-- their keys (the program from before does not know them).
-- Order:
--   1. If WhatsApp is connected: set WHATSAPP_INBOX_DISABLED=1 and wait until this is 0:
--      select count(*) from integration_inbox where provider = 'whatsapp' and status in ('received', 'failed', 'processing');
--   2. Put the OLD application code back. It works on this schema, so this file is seldom needed.
--   3. Run this. Undo newer migrations first. Not for use without approval.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
do $$ begin
  if not exists (select 1 from operix_meta.applied_migrations where name = '20270113000100_whatsapp_providers.sql') then
    raise exception '20270113000100_whatsapp_providers.sql is not applied';
  end if;
  if exists (select 1 from operix_meta.applied_migrations where name > '20270113000100_whatsapp_providers.sql') then
    raise exception 'a newer migration is still applied; undo it first';
  end if;
end $$;

-- Nobody stores another webhook between the delete and the narrower check.
lock table integration_inbox in access exclusive mode;
do $$ begin
  if exists (select 1 from integration_inbox where provider = 'whatsapp' and status in ('received', 'failed', 'processing')) then
    raise exception 'customers'' messages are still waiting to be read; see step 1';
  end if;
end $$;
delete from integration_inbox where provider = 'whatsapp';
alter table integration_inbox drop constraint integration_inbox_provider_check;
alter table integration_inbox add constraint integration_inbox_provider_check check (provider in ('shopify', 'bosta'));
drop function message_enqueue(uuid, text, text, text, jsonb, uuid, timestamptz, timestamptz), message_withdraw(uuid, text);
drop table message_outbox, message_choices;
alter table message_deliveries drop column provider;
delete from provider_connections where provider = 'whatsapp_openwa';
alter table provider_connections drop column live_state, drop column live_problems, drop column live_detail, drop column live_identity,
  drop column live_facts, drop column live_checked_at, drop column live_since, drop column caught_up_to;
delete from tenant_settings where key = 'messages.whatsapp_provider';

-- Else the next release would leave this migration out without a word.
delete from operix_meta.applied_migrations where name = '20270113000100_whatsapp_providers.sql';
commit;
