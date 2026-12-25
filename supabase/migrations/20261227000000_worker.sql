-- The computer agents use and the one where Maxelle itself works may run at the same time.
alter table maxelle.computer_sessions add column kind text not null default 'computer'
  check (kind in ('computer', 'worker'));
drop index maxelle.computer_sessions_live;
create unique index computer_sessions_live on maxelle.computer_sessions (user_id, kind)
  where ended_at is null;

-- One row while the person lets Maxelle work in the cloud. The sync code is sealed with a key that
-- is not in this database. Turning it off, or erasing the synced copy, deletes the row.
create table maxelle.workers (
  user_id text primary key references maxelle.accounts on delete cascade,
  sealed text not null,
  zone text not null,
  since timestamptz not null default now(),
  -- When an automation of the worker is next.
  due timestamptz
);
create index workers_by_due on maxelle.workers (due) where due is not null;
alter table maxelle.workers enable row level security;
revoke all on maxelle.workers from public, anon, authenticated;
