-- One private Realtime channel for each account, `account:<auth.uid()>`: presence tells which of
-- the person's devices are connected, and the broadcast `look` tells them to sync. A person joins
-- and writes to their own channel only. Row level security is already on there, and the table is
-- not ours to alter.
create policy "maxelle: read your own channel" on realtime.messages
  for select to authenticated
  using (
    (select realtime.topic()) = 'account:' || (select auth.uid())::text
    and extension in ('presence', 'broadcast')
  );

create policy "maxelle: write to your own channel" on realtime.messages
  for insert to authenticated
  with check (
    (select realtime.topic()) = 'account:' || (select auth.uid())::text
    and extension in ('presence', 'broadcast')
  );
