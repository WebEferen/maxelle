-- A row with drawn_from takes from another row of the same table. Grants have none.
alter table maxelle.credits add column expires_at timestamptz;
alter table maxelle.credits add column drawn_from text;
update maxelle.credits set expires_at = to_timestamp(split_part(source, ':', 3)::bigint)
  where kind = 'monthly' and source ~ '^models:[^:]+:[0-9]+$';
update maxelle.credits r set drawn_from = (
    select g.source from maxelle.credits g
    where g.ref = r.ref and g.amount > 0 order by g.source limit 1
  ) where r.kind = 'refund';

-- Minutes of calls and meetings, counted the way money is.
create table maxelle.minutes (
  user_id text not null,
  source text not null unique,
  amount bigint not null,
  kind text not null,
  ref text,
  at timestamptz not null default now(),
  expires_at timestamptz,
  drawn_from text
);
create index minutes_by_user on maxelle.minutes (user_id);

-- One row for each paid request. Open while ended_at is null, and then `held` is reserved.
create table maxelle.usage (
  id text primary key,
  user_id text not null,
  unit text not null check (unit in ('models', 'minutes')),
  model text,
  held bigint not null check (held >= 0),
  charged bigint check (charged between 0 and held),
  cost bigint check (cost >= 0),
  input_tokens integer,
  output_tokens integer,
  started_at timestamptz not null,
  expires_at timestamptz not null,
  ended_at timestamptz
);
create index usage_by_user on maxelle.usage (user_id, started_at);
create index usage_by_time on maxelle.usage (started_at);

alter table maxelle.minutes enable row level security;
alter table maxelle.usage enable row level security;
revoke all on maxelle.minutes, maxelle.usage from public, anon, authenticated;
