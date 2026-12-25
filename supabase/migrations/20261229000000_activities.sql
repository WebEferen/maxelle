-- Where to push Live Activities. The service holds counts, times and tokens, and no text.
create table maxelle.activities (
  user_id text not null references maxelle.accounts on delete cascade,
  device text not null,
  -- A name only the person's devices can make. Empty for the token that starts an activity.
  activity text not null,
  token text not null unique,
  sandbox boolean not null default false,
  -- The activity last started by push on this phone.
  started text,
  pushed timestamptz,
  at timestamptz not null default now(),
  primary key (user_id, device, activity)
);
create table maxelle.activity_pushes (
  user_id text not null references maxelle.accounts on delete cascade,
  at timestamptz not null
);
create index activity_pushes_user on maxelle.activity_pushes (user_id, at);
alter table maxelle.activities enable row level security;
alter table maxelle.activity_pushes enable row level security;
revoke all on maxelle.activities, maxelle.activity_pushes from public, anon, authenticated;
