/** Creates the tables and registers the desktop and phone apps for sign-in. Safe to run again. */
import { Client } from 'pg';
import { schema } from '../packages/sync/service.ts';

const { DATABASE_URL_UNPOOLED: database, CLERK_SECRET_KEY: secret } = process.env;
if (!database || !secret) throw new Error('DATABASE_URL_UNPOOLED and CLERK_SECRET_KEY are needed.');

const db = new Client({ connectionString: database });
await db.connect();
await db.query(schema);
const { rows } = await db.query<{ name: string }>(
  "select table_name as name from information_schema.tables where table_schema = 'public' order by 1",
);
await db.end();
console.log('Tables:', rows.map(({ name }) => name).join(', '));

const apps = {
  'Maxelle for desktop': 'http://127.0.0.1:47831/oauth/callback',
  'Maxelle for phones': 'maxelle://sign-in',
};
const shared = {
  scopes: 'openid profile email offline_access',
  public: true,
  pkce_required: true,
};
interface App {
  name: string;
  client_id: string;
  public: boolean;
  pkce_required?: boolean;
  redirect_uris: string[];
}
async function clerk(method: string, body?: object, path = 'oauth_applications'): Promise<unknown> {
  const response = await fetch('https://api.clerk.com/v1/' + path, {
    method,
    headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const answer: unknown = await response.json();
  if (!response.ok) throw new Error(`Clerk ${response.status}: ${JSON.stringify(answer)}`);
  return answer;
}
// The service checks the signature of a token itself, and only a JWT has one.
await clerk('PATCH', { oauth_jwt_access_tokens: true }, 'instance/oauth_application_settings');
const { data } = (await clerk('GET')) as { data: App[] };
for (const [name, back] of Object.entries(apps)) {
  const app =
    data.find((entry) => entry.name === name) ??
    ((await clerk('POST', { ...shared, name, redirect_uris: [back] })) as App);
  console.log(name + ':', app.client_id, 'public:', app.public, 'PKCE:', app.pkce_required);
  console.log('Returns to:', app.redirect_uris.join(', '));
}
