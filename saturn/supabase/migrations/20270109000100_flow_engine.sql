-- Automation flows: more ways to start, and a log people can work from.
--   event_at     when the thing happened that started the run (started_at is
--                when SATURN began with it)
--   started_by   the person who started it by hand
--   handled_at   a failed run somebody has dealt with; empty: it still waits
--                for a person. Trying it again empties it.
-- Additive; no row is changed and the program before this one ignores all of it.
-- Going back: the program before this one does not know the new starts, the
-- "note" step, the new fields, or groups of conditions. It would IGNORE a group
-- and take the wrong way. So first, still with this program, pause the flows
-- that this lists and stop their runs (Automations -> the flow -> Stop runs):
--   select f.id, f.name, f.status from flows f where exists (
--     select 1 from flow_versions v, jsonb_array_elements(v.graph -> 'nodes') n
--      where v.flow_id = f.id and ((f.status <> 'archived' and v.version in (f.live_version, f.latest_version))
--             or exists (select 1 from flow_runs r where r.flow_id = f.id and r.version = v.version and r.status in ('pending','waiting','running')))
--        and (n ->> 'kind' = 'note' or n #> '{config,groups}' is not null
--             or n #>> '{config,type}' in ('order_waiting','call_result','payment_collected','problem_opened','manual')
--             or (n #> '{config,rules}')::text ~ '"(order_age_hours|state_age_hours|hour|weekday|last_call|amount_due|collected|open_problems)"'));
-- (An archived flow in the list still has runs under way.)
-- The old program also shows the notes of flows, which can name a customer, to
-- everybody who reads orders. Empty them first if that matters:
--   update order_events set note = null where event_type = 'note' and metadata @> '{"flow": true}';
-- Then put the old program back. The columns and indexes below may stay.

set local lock_timeout = '5s';

alter table flow_runs add column if not exists event_at timestamptz;
alter table flow_runs add column if not exists started_by uuid references users(id) on delete set null;
alter table flow_runs add column if not exists handled_at timestamptz;
alter table flow_runs add column if not exists handled_by uuid references users(id) on delete set null;

-- What still waits for a person, and how a flow's last runs ended.
create index if not exists flow_runs_attention_idx on flow_runs (organization_id, started_at desc) where status = 'failed' and handled_at is null;
create index if not exists flow_runs_ended_idx on flow_runs (flow_id, finished_at desc) where status in ('completed', 'failed');
-- The figures of each flow on the list, without reading its whole history.
create index if not exists flow_runs_figures_idx on flow_runs (flow_id, status, started_at) include (organization_id);
-- The newest calls, collected payments and problems are looked for every minute.
create index if not exists cod_attempts_calls_idx on cod_attempts (organization_id, created_at) where channel = 'call';
create index if not exists payments_collected_idx on payments (organization_id, collected_at) where collected_at is not null;
create index if not exists exceptions_recent_idx on exceptions (organization_id, created_at);
