import { cloud } from '../../../packages/sync/cloud.ts';
import { removeAccount, ServiceError, type Sql } from '../../../packages/sync/service.ts';

export interface DeletionParts {
  /** True while a subscription would go on charging. */
  charging(): Promise<boolean>;
  /** Removes the cloud computer, if there is one. */
  computer(): Promise<unknown>;
  supabaseSecret?: string;
  clerkSecret?: string;
  request?: typeof fetch;
}

/**
 * Deletes the sign-ins, the synced copy and the account. Records of what was bought stay. The
 * identities stay without a person, so a token that still lives cannot make the account again.
 */
export async function deleteAccount(
  sql: Sql,
  user: string,
  { charging, computer, supabaseSecret, clerkSecret, request = fetch }: DeletionParts,
): Promise<{ removed: true }> {
  if (await charging())
    throw new ServiceError(409, 'Cancel your plan first, then delete the account.');
  const { rows } = await sql.query(
    'select provider, subject from maxelle.identities where person_id = $1',
    [user],
  );
  if (!supabaseSecret && rows.some((row) => row.provider === 'supabase'))
    throw new ServiceError(503, 'Accounts cannot be deleted right now. Write to us.');
  const remove = async (url: string, headers: Record<string, string>) => {
    const response = await request(url, {
      method: 'DELETE',
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok && response.status !== 404)
      throw new ServiceError(502, 'The account could not be deleted. Try again.');
  };
  await computer();
  for (const { provider, subject } of rows) {
    const id = encodeURIComponent(String(subject));
    if (provider === 'supabase')
      await remove(cloud.auth + '/admin/users/' + id, {
        apikey: supabaseSecret!,
        Authorization: 'Bearer ' + supabaseSecret,
      });
    else if (clerkSecret)
      await remove('https://api.clerk.com/v1/users/' + id, {
        Authorization: 'Bearer ' + clerkSecret,
      });
  }
  await removeAccount(sql, user);
  await sql.query('delete from maxelle.people where id = $1', [user]);
  return { removed: true };
}
