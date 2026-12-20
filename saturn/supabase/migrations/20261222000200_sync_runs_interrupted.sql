-- =============================================================================
-- Sync runs: a run whose server stopped mid-way is "interrupted" (not
-- "failed": nothing in it failed). Set only by the stale-run recovery, which
-- closes a "running" row once no server holds that business's sync lock.
-- Existing rows are left as they are.
-- =============================================================================
alter table sync_runs drop constraint if exists sync_runs_status_check;
alter table sync_runs add constraint sync_runs_status_check
  check (status in ('running', 'success', 'partial', 'failed', 'interrupted'));
