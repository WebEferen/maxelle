/** What the tests stand on: a database like a new Supabase project, and its sign-in service. */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cloud } from './cloud.js';

function migrations(): string {
  let root = process.cwd();
  while (!existsSync(join(root, 'supabase/migrations'))) {
    if (dirname(root) === root) throw new Error('supabase/migrations was not found.');
    root = dirname(root);
  }
  const folder = join(root, 'supabase/migrations');
  return readdirSync(folder)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => readFileSync(join(folder, name), 'utf8'))
    .join('\n');
}

/** The roles of Supabase, and its storage and realtime tables with the rights it gives by default. */
export const roles = `create role anon; create role authenticated; create role supabase_auth_admin;
create schema storage;
create table storage.buckets (id text primary key, name text not null, public boolean default false,
  file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id serial primary key, bucket_id text references storage.buckets, name text);
alter table storage.buckets enable row level security;
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated;
grant all on all tables in schema storage to anon, authenticated;
grant usage on all sequences in schema storage to anon, authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create schema realtime;
create table realtime.messages (id serial primary key, topic text, extension text);
create function realtime.topic() returns text language sql stable as
  $$ select current_setting('realtime.topic', true) $$;
alter table realtime.messages enable row level security;
grant usage on schema auth, realtime to anon, authenticated;
grant select, insert on realtime.messages to anon, authenticated;
grant usage on all sequences in schema realtime to anon, authenticated;
`;
export const schema = roles + migrations();

interface Session {
  user: string;
  refresh: string;
  parent?: string;
}

/** Supabase Auth as far as the apps use it, with single use refresh tokens and rate limits. */
export function fakeAuth() {
  const codes = new Map<string, string>();
  const grants = new Map<string, { user: string; challenge: string }>();
  const sessions = new Set<Session>();
  const access = new Map<string, Session>();
  const spent = new Map<string, Session>();
  const seen: string[] = [];
  let count = 0;
  const auth = {
    seen,
    /** Seconds an access token lasts. */
    lifetime: 3600,
    /** The next requests for a code or a check of one are refused for going too fast. */
    limited: false,
    /** The mail server refuses, as before it is switched on. */
    mailBroken: false,
    /** The code of the last email to this address. */
    codeFor: (email: string) => codes.get(email)!,
    expire: (email: string) => void codes.delete(email),
    userOf: (token: string) => {
      const session = access.get(token);
      return session && sessions.has(session) ? session.user : undefined;
    },
    sessionsOf: (user: string) => [...sessions].filter((entry) => entry.user === user).length,
    endSessions: () => sessions.clear(),
    /** What the provider sends back to the app after the person agreed in the browser. */
    consent(page: string, user: string): URLSearchParams {
      const asked = new URL(page).searchParams;
      const code = 'grant-' + ++count;
      grants.set(code, { user, challenge: asked.get('code_challenge')! });
      const back = new URLSearchParams(asked.get('redirect_to')!.split('?')[1] ?? '');
      back.set('code', code);
      return back;
    },
    handle(address: string, init?: RequestInit): Response | undefined {
      if (!address.startsWith(cloud.auth + '/')) return undefined;
      const url = new URL(address);
      const path = url.pathname.slice('/auth/v1'.length);
      const headers = new Headers(init?.headers);
      seen.push(path + url.search);
      const refuse = (status: number, error_code: string, msg = error_code) =>
        Response.json({ code: status, error_code, msg }, { status });
      if (headers.get('apikey') !== cloud.publishableKey) return refuse(401, 'no_api_key');
      if (path === '/logout') {
        const session = access.get((headers.get('authorization') ?? '').slice(7));
        if (url.searchParams.get('scope') !== 'local' || !session) return refuse(401, 'bad_jwt');
        sessions.delete(session);
        return new Response(null, { status: 204 });
      }
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const issue = (session: Session) => {
        const token = 'access-' + ++count;
        access.set(token, session);
        return Response.json({
          access_token: token,
          refresh_token: session.refresh,
          expires_in: auth.lifetime,
          user: { id: 'uuid-' + session.user, email: session.user + '@example.com' },
        });
      };
      const open = (user: string) => {
        const session = { user, refresh: 'refresh-' + ++count };
        sessions.add(session);
        return issue(session);
      };
      if (auth.limited && (path === '/otp' || path === '/verify'))
        return refuse(
          429,
          'over_email_send_rate_limit',
          'For security purposes, you can only request this after 42 seconds.',
        );
      if (path === '/otp') {
        if (body.create_user !== true) return refuse(422, 'otp_disabled');
        if (auth.mailBroken)
          return refuse(500, 'unexpected_failure', 'Error sending confirmation email');
        codes.set(String(body.email), String(100000 + ++count));
        return Response.json({});
      }
      if (path === '/verify') {
        const email = String(body.email);
        if (body.type !== 'email' || codes.get(email) !== body.token)
          return refuse(403, 'otp_expired');
        codes.delete(email);
        return open(email.split('@')[0]!);
      }
      if (url.searchParams.get('grant_type') === 'pkce') {
        const grant = grants.get(String(body.auth_code));
        const challenge = createHash('sha256')
          .update(String(body.code_verifier))
          .digest('base64url');
        if (!grant || grant.challenge !== challenge) return refuse(400, 'bad_code_verifier');
        grants.delete(String(body.auth_code));
        return open(grant.user);
      }
      const token = String(body.refresh_token);
      for (const session of sessions) {
        if (session.refresh === token) {
          session.parent = token;
          session.refresh = 'refresh-' + ++count;
          spent.set(token, session);
          return issue(session);
        }
        // The one before still works, for a client that never saved the answer.
        if (session.parent === token) return issue(session);
      }
      const old = spent.get(token);
      if (old) sessions.delete(old);
      return refuse(400, old ? 'refresh_token_already_used' : 'refresh_token_not_found');
    },
  };
  return auth;
}
