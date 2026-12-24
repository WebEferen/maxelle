-- A bot in a meeting. The link and the title are not kept, and every line is sealed for the one
-- computer that takes the notes. A row goes once that computer has everything.
create table maxelle.meeting_keys (
  user_id text not null references maxelle.people on delete cascade,
  device text not null,
  open text not null,
  at timestamptz not null default now(),
  primary key (user_id, device)
);
create table maxelle.meeting_bots (
  id text primary key,
  user_id text not null references maxelle.people on delete cascade,
  provider_id text unique,
  open text not null,
  about text,
  -- The first name the person goes by in the meeting, to know whether they are there.
  person text,
  present jsonb not null default '[]',
  seen boolean not null default false,
  left_at timestamptz,
  state text not null default 'joining',
  why text,
  most integer not null,
  minutes integer not null default 0,
  started_at timestamptz not null,
  recording_at timestamptz,
  checked_at timestamptz,
  ended_at timestamptz
);
create index meeting_bots_by_user on maxelle.meeting_bots (user_id);
create table maxelle.meeting_lines (
  bot text not null references maxelle.meeting_bots on delete cascade,
  seq bigint generated always as identity,
  sealed text not null,
  primary key (bot, seq)
);
-- Each event of the provider counts once.
create table maxelle.meeting_events (
  id text primary key,
  bot text not null references maxelle.meeting_bots on delete cascade
);
alter table maxelle.meeting_keys enable row level security;
alter table maxelle.meeting_bots enable row level security;
alter table maxelle.meeting_lines enable row level security;
alter table maxelle.meeting_events enable row level security;
revoke all on maxelle.meeting_keys, maxelle.meeting_bots, maxelle.meeting_lines,
  maxelle.meeting_events from public, anon, authenticated;
