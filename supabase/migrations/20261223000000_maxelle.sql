-- Supabase serves the public schema to anyone with the publishable key, so everything lives here.
create schema maxelle;
revoke all on schema maxelle from public;

-- Our own account. Its id is what every other table calls user_id.
create table maxelle.people (
  id text primary key,
  email text,
  plan text check (plan in ('premium', 'ultimate')),
  billing_wrote text check (billing_wrote in ('premium', 'ultimate')),
  billing_hand text check (billing_hand in ('premium', 'ultimate')),
  billed boolean not null default false,
  created_at timestamptz not null default now()
);
-- Who a sign-in provider says someone is. A row without a person belongs to a deleted account.
create table maxelle.identities (
  provider text not null check (provider in ('supabase', 'clerk')),
  subject text not null,
  person_id text references maxelle.people on delete set null,
  created_at timestamptz not null default now(),
  primary key (provider, subject)
);
create index identities_by_person on maxelle.identities (person_id);
-- Set once the service answered from this database. The move refuses to copy over it then.
create table maxelle.live (
  one boolean primary key default true check (one)
);

create table maxelle.accounts (
  user_id text primary key,
  proof text not null,
  seq bigint not null default 0,
  bytes bigint not null default 0,
  created_at timestamptz not null default now()
);
create table maxelle.records (
  user_id text not null references maxelle.accounts on delete cascade,
  id text not null,
  seq bigint not null,
  sealed text,
  primary key (user_id, id)
);
create index records_by_seq on maxelle.records (user_id, seq);
create table maxelle.devices (
  user_id text not null references maxelle.accounts on delete cascade,
  id text not null,
  push jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);
create table maxelle.alerts (
  user_id text not null references maxelle.accounts on delete cascade,
  id text not null,
  due timestamptz not null,
  sealed text not null,
  primary key (user_id, id)
);
create index alerts_by_due on maxelle.alerts (due);
create table maxelle.parcels (
  user_id text not null references maxelle.accounts on delete cascade,
  id text not null,
  sealed text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);
create index parcels_by_age on maxelle.parcels (created_at);
create table maxelle.hook_boxes (
  id text primary key,
  user_id text not null references maxelle.accounts on delete cascade,
  device text not null,
  open text not null
);
create index hook_boxes_by_user on maxelle.hook_boxes (user_id);
create table maxelle.hook_mail (
  id text primary key,
  box text not null references maxelle.hook_boxes on delete cascade,
  sealed text not null,
  created_at timestamptz not null default now()
);
create index hook_mail_by_box on maxelle.hook_mail (box);
create index hook_mail_by_age on maxelle.hook_mail (created_at);
-- What was bought outlives the synced copy, so none of these cascade from accounts.
create table maxelle.customers (
  user_id text primary key,
  stripe_id text not null unique
);
create table maxelle.billing_events (
  id text primary key,
  at timestamptz not null default now()
);
create table maxelle.credits (
  user_id text not null,
  source text not null unique,
  amount bigint not null,
  kind text not null,
  ref text,
  at timestamptz not null default now()
);
create index credits_by_user on maxelle.credits (user_id);
create index credits_by_ref on maxelle.credits (ref);
-- Not tied to accounts: a computer works without syncing, and its hours outlive an erased copy.
create table maxelle.computer_sessions (
  id text primary key,
  user_id text not null,
  started_at timestamptz not null,
  deadline timestamptz not null,
  ended_at timestamptz,
  url text
);
create unique index computer_sessions_live on maxelle.computer_sessions (user_id) where ended_at is null;
create index computer_sessions_by_user on maxelle.computer_sessions (user_id, started_at);

alter table maxelle.people enable row level security;
alter table maxelle.identities enable row level security;
alter table maxelle.live enable row level security;
alter table maxelle.accounts enable row level security;
alter table maxelle.records enable row level security;
alter table maxelle.devices enable row level security;
alter table maxelle.alerts enable row level security;
alter table maxelle.parcels enable row level security;
alter table maxelle.hook_boxes enable row level security;
alter table maxelle.hook_mail enable row level security;
alter table maxelle.customers enable row level security;
alter table maxelle.billing_events enable row level security;
alter table maxelle.credits enable row level security;
alter table maxelle.computer_sessions enable row level security;

revoke all on all tables in schema maxelle from public, anon, authenticated;
revoke all on schema maxelle from anon, authenticated;
alter default privileges in schema maxelle revoke all on tables from public, anon, authenticated;

-- Password sign-in cannot be switched off in the settings, so no token is ever issued for one.
create function maxelle.no_password(event jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select case
    when event->>'authentication_method' = 'password'
      or coalesce(event->'claims'->'amr', '[]') @> '[{"method": "password"}]'
    then '{"error": {"http_code": 403, "message": "Password sign-in is off."}}'::jsonb
    else jsonb_build_object('claims', event->'claims')
  end
$$;
revoke execute on function maxelle.no_password from public, anon, authenticated;
grant usage on schema maxelle to supabase_auth_admin;
grant execute on function maxelle.no_password to supabase_auth_admin;
