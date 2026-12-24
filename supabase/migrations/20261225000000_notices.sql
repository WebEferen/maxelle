-- Which notifications were sent right away, so one event rings once and a computer cannot flood.
create table maxelle.notices (
  user_id text not null references maxelle.accounts on delete cascade,
  id text not null,
  at timestamptz not null default now(),
  primary key (user_id, id)
);
alter table maxelle.notices enable row level security;
