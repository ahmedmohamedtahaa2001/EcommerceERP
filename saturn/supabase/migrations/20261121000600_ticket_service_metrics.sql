-- =============================================================================
-- Customer service metrics (Nexus comparison): first response, reopen
-- tracking for first-contact resolution, and a subject line.
-- Statuses: open → assigned → pending (we owe an answer) / waiting (on the
-- customer) → resolved → closed; reopening goes back to open.
-- =============================================================================
alter table tickets
  add column subject           text check (subject is null or length(subject) <= 200),
  add column first_response_at timestamptz,
  add column reopened_count    integer not null default 0,
  add column closed_at         timestamptz;

-- Backfill first responses from existing customer-facing replies.
update tickets t set first_response_at = m.first_at
  from (select ticket_id, min(created_at) as first_at from ticket_messages
         where direction = 'outbound' and not internal group by ticket_id) m
 where m.ticket_id = t.id and t.first_response_at is null;

create index tickets_open_idx on tickets (organization_id, created_at)
  where status not in ('resolved', 'closed');
