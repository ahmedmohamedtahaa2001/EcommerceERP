-- Whom an open problem is waiting for (G24). It only explains: the limit keeps
-- running and nothing else changes. Null: nobody has said. Additive.
-- Going back: the columns can stay.

set local lock_timeout = '5s';

alter table exceptions add column if not exists waiting_for text;
alter table exceptions add column if not exists waiting_since timestamptz;
alter table exceptions drop constraint if exists exceptions_waiting_for_check;
alter table exceptions add constraint exceptions_waiting_for_check
  check (waiting_for is null or waiting_for in ('staff', 'customer', 'courier', 'warehouse', 'supplier'));
