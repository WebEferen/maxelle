-- Synced documents. Names, types and contents are sealed on the device before they arrive.
alter table maxelle.accounts add column documents_seq bigint not null default 0;

-- The newest version of each document. A deleted one keeps its row, without an object.
create table maxelle.documents (
  user_id text not null references maxelle.accounts on delete cascade,
  id text not null,
  seq bigint not null,
  version text not null,
  sealed text not null,
  object text,
  primary key (user_id, id)
);
create index documents_by_seq on maxelle.documents (user_id, seq);
-- One row for each object in Storage that belongs to a document or is on its way there.
create table maxelle.document_objects (
  name text primary key,
  user_id text not null references maxelle.accounts on delete cascade,
  document text not null,
  content text not null,
  size bigint not null check (size >= 0),
  ready boolean not null default false,
  created_at timestamptz not null default now()
);
create index document_objects_by_user on maxelle.document_objects (user_id, document);
create unique index document_objects_pending on maxelle.document_objects (user_id, document)
  where not ready;
-- What Storage still has to delete. Not tied to accounts, so it outlives them. A signed address
-- can be used until `until`, and only after that is a row forgotten.
create table maxelle.document_trash (
  name text primary key,
  user_id text not null,
  until timestamptz not null,
  removed boolean not null default false
);
create index document_trash_by_user on maxelle.document_trash (user_id);
create index document_trash_waiting on maxelle.document_trash (removed, until);

-- Whatever removes a row, a cascade included, the object is remembered for deletion.
create function maxelle.trash_document_object() returns trigger
language plpgsql set search_path = '' as $$
begin
  insert into maxelle.document_trash (name, user_id, until)
  values (old.name, old.user_id, old.created_at + interval '2 hours 10 minutes')
  on conflict (name) do nothing;
  return null;
end
$$;
revoke execute on function maxelle.trash_document_object from public, anon, authenticated;
create trigger document_objects_trash after delete on maxelle.document_objects
  for each row execute function maxelle.trash_document_object();

alter table maxelle.documents enable row level security;
alter table maxelle.document_objects enable row level security;
alter table maxelle.document_trash enable row level security;
revoke all on maxelle.documents, maxelle.document_objects, maxelle.document_trash
  from public, anon, authenticated;

-- A private bucket. The size is that of the largest document once sealed.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('documents', 'documents', false, 52430200, array['application/octet-stream'])
on conflict (id) do update set public = false,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
-- Only signed addresses from the service open it, even if a permissive policy is added later.
create policy documents_closed on storage.objects as restrictive for all to anon, authenticated
  using (bucket_id <> 'documents') with check (bucket_id <> 'documents');
