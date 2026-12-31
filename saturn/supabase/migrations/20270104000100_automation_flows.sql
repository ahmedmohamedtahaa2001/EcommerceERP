-- Automation flows: the owner draws "when this happens, do that", and SATURN
-- runs it for each order. Also offers of a second product by message, and
-- tags that rules put on orders.
--   flows      one flow and which of its versions is live
--   flow_versions   what it looked like each time it was saved; never changed
--   flow_runs       one run per event, claimed before anything is done
--   flow_run_steps  what each step did, and how it ended
--   flow_signals    events no other table keeps (a customer given back by a caller)
--   event_messages  who told about an event of an order, so that a flow and an
--                   automatic message never both do
--   inbound_messages  customer messages already read: Meta may deliver one twice
-- Nothing runs until a flow is published. Additive.
-- Going back: stop the runs and put the old program back first. Then drop the
-- trigger signal_call_released and its function, these tables, tag_rules,
-- tag_rule_state, upsell_*, the policy order_tags_update, order_tags.source
-- and the index shipment_events_recent_idx.

set local lock_timeout = '5s';

create table flows (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  status text not null default 'draft' check (status in ('draft', 'published', 'paused', 'archived')),
  latest_version integer not null default 1,
  -- The version new runs use. Saving a newer one changes nothing until it is published.
  live_version integer,
  trigger_type text not null default '',
  -- Only events after this moment count: publishing never reaches back.
  published_at timestamptz,
  published_by uuid references users(id) on delete set null,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'published' or (live_version is not null and published_at is not null))
);
create index if not exists flows_org_idx on flows (organization_id, status);

create table flow_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  flow_id uuid not null references flows(id) on delete cascade,
  version integer not null,
  graph jsonb not null check (jsonb_typeof(graph) = 'object'),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (flow_id, version)
);

create table flow_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  flow_id uuid not null references flows(id) on delete cascade,
  version integer not null,
  order_id uuid not null references orders(id) on delete cascade,
  -- The event it began with. One event starts one flow once, however often it is seen.
  source_id uuid not null,
  status text not null default 'pending' check (status in ('pending', 'running', 'waiting', 'completed', 'failed', 'cancelled')),
  waiting_for text check (waiting_for in ('time', 'answer', 'hours', 'retry')),
  node_id text not null,
  resume_at timestamptz not null default now(),
  attempt integer not null default 1,
  -- Tries of the step it is on, after a clear "not now" of a provider.
  tries integer not null default 0,
  claimed_at timestamptz,
  -- The question the customer is asked now, and what they answered.
  asked_message_id text,
  -- The first time they were asked to confirm; kept to the end. Written before
  -- the question is sent, and taken back only when it clearly was not sent.
  asked_at timestamptz,
  answer jsonb,
  notes jsonb not null default '{}'::jsonb,
  -- It asks the customer to confirm: the usual confirmation message keeps quiet.
  asks_confirmation boolean not null default false,
  error_code text,
  error_detail text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (flow_id, source_id)
);
create index if not exists flow_runs_due_idx on flow_runs (organization_id, resume_at) where status in ('pending', 'waiting', 'running');
create index if not exists flow_runs_recent_idx on flow_runs (organization_id, started_at desc);
create index if not exists flow_runs_order_idx on flow_runs (order_id, flow_id);
create index if not exists flow_runs_asked_idx on flow_runs (organization_id, asked_message_id) where asked_message_id is not null;

create table flow_run_steps (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  run_id uuid not null references flow_runs(id) on delete cascade,
  node_id text not null,
  kind text not null,
  attempt integer not null default 1,
  status text not null check (status in ('running', 'waiting', 'done', 'failed')),
  exit text,
  output jsonb not null default '{}'::jsonb,
  error_code text,
  error_detail text,
  channel text,
  provider_message_id text,
  started_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz
);
create index if not exists flow_run_steps_run_idx on flow_run_steps (run_id, started_at);
create index if not exists flow_run_steps_recent_idx on flow_run_steps (organization_id, started_at);
create index if not exists flow_run_steps_message_idx on flow_run_steps (organization_id, provider_message_id) where provider_message_id is not null;

create table flow_signals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  kind text not null check (kind in ('call_released')),
  order_id uuid not null references orders(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists flow_signals_org_idx on flow_signals (organization_id, created_at);
create index if not exists flow_signals_order_idx on flow_signals (order_id);

create table event_messages (
  organization_id uuid not null references organizations(id) on delete cascade,
  order_id uuid not null references orders(id) on delete cascade,
  -- The automatic message that tells the same thing, e.g. order_shipped.
  event text not null,
  sender text not null check (sender in ('flow', 'recipe')),
  claimed_at timestamptz not null default now(),
  -- It went out, or perhaps did. Null: not yet; given back when it fails for certain.
  told_at timestamptz,
  -- The runs that are telling it now. The last one that fails gives it back.
  holders uuid[] not null default '{}',
  primary key (order_id, event)
);

create table inbound_messages (
  organization_id uuid not null references organizations(id) on delete cascade,
  message_id text not null check (char_length(message_id) between 1 and 300),
  taken_at timestamptz not null default now(),
  -- Null: the server stopped while reading it; a later copy may be read.
  done_at timestamptz,
  tries integer not null default 1,
  -- Set before the answer changes anything: another reading of the same message
  -- may act on this order only, never on the customer's next one.
  order_id uuid,
  read_by text check (read_by in ('flow', 'flow_saved', 'usual')),
  primary key (organization_id, message_id)
);
create index if not exists inbound_messages_age_idx on inbound_messages (taken_at);
-- A flow that starts from a parcel's news looks for the newest every minute.
create index if not exists shipment_events_recent_idx on shipment_events (organization_id, created_at);

-- A customer who was someone's to call and is nobody's now. Written only while
-- a live flow waits for it.
create or replace function trg_signal_call_released() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into flow_signals (organization_id, kind, order_id)
  select new.organization_id, 'call_released', new.order_id
   where exists (select 1 from flows f
                  where f.organization_id = new.organization_id and f.status = 'published' and f.trigger_type = 'call_released')
     -- A task can outlive its order, and deleting an account gives nobody back.
     and exists (select 1 from orders o where o.id = new.order_id)
     and exists (select 1 from users u where u.id = old.assigned_to);
  return null;
end $$;
revoke all on function trg_signal_call_released() from public, anon, authenticated;
create or replace trigger signal_call_released after update of assigned_to on cod_tasks
  for each row when (old.assigned_to is not null and new.assigned_to is null and new.status in ('pending', 'needs_agent'))
  execute function trg_signal_call_released();

-- A second product offered by message. The price is what a person typed here.
create table upsell_offers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  -- The order must hold this product. Null with needs_product: that product is gone, so no order fits.
  trigger_product_id uuid references products(id) on delete set null,
  needs_product boolean not null default false,
  -- Null: the product is gone. The answers it got stay.
  variant_id uuid references variants(id) on delete set null,
  price_minor integer not null check (price_minor >= 0),
  message text not null check (char_length(btrim(message)) between 1 and 1000),
  active boolean not null default true,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists upsell_offers_org_idx on upsell_offers (organization_id, created_at desc);

create table upsell_answers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  offer_id uuid not null references upsell_offers(id) on delete cascade,
  run_id uuid not null references flow_runs(id) on delete cascade,
  order_id uuid not null references orders(id) on delete cascade,
  -- What was offered then, whatever the offer says later.
  price_minor integer not null,
  result text not null default 'sent' check (result in ('sent', 'accepted', 'rejected', 'no_response', 'too_late', 'not_eligible')),
  sent_at timestamptz not null default now(),
  answered_at timestamptz,
  unique (run_id, offer_id)
);
create index if not exists upsell_answers_offer_idx on upsell_answers (offer_id, result);
create index if not exists upsell_answers_order_idx on upsell_answers (order_id);

-- Tags by rules. Rules take off only what rules put on.
alter table order_tags add column if not exists source text not null default 'person' check (source in ('person', 'rule', 'flow'));
-- A person who puts a tag on that a rule had put on makes it their own.
drop policy if exists order_tags_update on order_tags;
create policy order_tags_update on order_tags for update
  using (organization_id = any ((select app_perm_orgs('orders:update'))::uuid[]))
  with check (organization_id = any ((select app_perm_orgs('orders:update'))::uuid[]));
grant update (source) on order_tags to ops_app;

create table tag_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  tag_id uuid not null references tags(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  match text not null default 'all' check (match in ('all', 'any')),
  rules jsonb not null check (jsonb_typeof(rules) = 'array'),
  -- With one tag per order, the highest wins.
  priority integer not null default 0 check (priority between 0 and 100),
  enabled boolean not null default false,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists tag_rules_org_idx on tag_rules (organization_id);
-- How far the rules have looked. They start from "now": old orders are not touched.
create table tag_rule_state (
  organization_id uuid primary key references organizations(id) on delete cascade,
  checked_to timestamptz not null default now(),
  -- In the middle of many changes: the last order looked at.
  cursor_at timestamptz,
  cursor_id uuid
);

do $$
declare t text;
begin
  foreach t in array array['flows', 'flow_versions', 'flow_runs', 'flow_run_steps', 'flow_signals',
                           'event_messages', 'inbound_messages', 'upsell_offers', 'upsell_answers', 'tag_rules', 'tag_rule_state'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from public, anon, authenticated, ops_app', t);
  end loop;
  -- Drawn by whoever manages the settings; read with the orders they act on.
  foreach t in array array['flows', 'flow_versions', 'upsell_offers', 'tag_rules'] loop
    execute format('drop policy if exists %I on %I', t || '_read', t);
    execute format('create policy %I on %I for select using (organization_id = any ((select app_perm_orgs(''orders:read''))::uuid[]))', t || '_read', t);
    execute format('drop policy if exists %I on %I', t || '_insert', t);
    execute format('create policy %I on %I for insert with check (organization_id = any ((select app_perm_orgs(''settings:manage''))::uuid[]))', t || '_insert', t);
    execute format('grant select, insert on %I to ops_app', t);
  end loop;
  foreach t in array array['flows', 'upsell_offers', 'tag_rules'] loop
    execute format('drop policy if exists %I on %I', t || '_update', t);
    execute format('create policy %I on %I for update using (organization_id = any ((select app_perm_orgs(''settings:manage''))::uuid[]))
                    with check (organization_id = any ((select app_perm_orgs(''settings:manage''))::uuid[]))', t || '_update', t);
    execute format('grant update on %I to ops_app', t);
  end loop;
  -- Written only by the server that carries the runs out.
  foreach t in array array['flow_runs', 'flow_run_steps', 'upsell_answers'] loop
    execute format('drop policy if exists %I on %I', t || '_read', t);
    execute format('create policy %I on %I for select using (organization_id = any ((select app_perm_orgs(''orders:read''))::uuid[]))', t || '_read', t);
    execute format('grant select on %I to ops_app', t);
  end loop;
end $$;
drop policy if exists tag_rules_delete on tag_rules;
create policy tag_rules_delete on tag_rules for delete using (organization_id = any ((select app_perm_orgs('settings:manage'))::uuid[]));
grant delete on tag_rules to ops_app;
