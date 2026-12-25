-- Sign-ins of integrations that a person lets Maxelle use in the cloud too. They are sealed on the
-- computer with a key made from the sync code, so nothing here can be read from this database.
create table maxelle.connections (
  user_id text not null references maxelle.accounts on delete cascade,
  id text not null,
  sealed text not null,
  version integer not null default 1,
  -- Who may renew the sign-in now. A renewal key often works once, so only one side does it.
  lease_by text check (lease_by in ('computer', 'worker')),
  lease_until timestamptz,
  at timestamptz not null default now(),
  primary key (user_id, id)
);
alter table maxelle.connections enable row level security;
revoke all on maxelle.connections from public, anon, authenticated;
