import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { decodeDirectory } from './directory.js';
import { accessOf, createSignIns } from './sign-in.js';
import { openVault } from './vault.js';

const url = 'https://mcp.vendor.com/mcp';
const source = { id: 'vendor', url };
const json = (value: unknown, status = 200, headers = {}) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

function vendor({ registration = true } = {}) {
  const bodies: string[] = [];
  let grants = 0;
  const fetch: FetchLike = async (input, init) => {
    const { pathname, origin } = new URL(input);
    if (pathname === '/mcp')
      return json({}, 401, {
        'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
      });
    if (pathname.startsWith('/.well-known/oauth-protected-resource'))
      return json({ resource: url, authorization_servers: ['https://id.vendor.com'] });
    if (pathname.startsWith('/.well-known/oauth-authorization-server'))
      return json({
        issuer: 'https://id.vendor.com',
        authorization_endpoint: 'https://id.vendor.com/authorize',
        token_endpoint: 'https://id.vendor.com/token',
        ...(registration ? { registration_endpoint: 'https://id.vendor.com/register' } : {}),
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
      });
    if (pathname === '/register')
      return json({ client_id: 'c1', redirect_uris: ['http://127.0.0.1:1/oauth/callback'] }, 201);
    if (pathname === '/token') {
      bodies.push(String(init?.body));
      grants++;
      return json({
        access_token: 'access-' + grants,
        refresh_token: 'refresh-' + grants,
        token_type: 'Bearer',
        expires_in: 30,
      });
    }
    return json({}, 404);
  };
  return { fetch, bodies };
}

function setup() {
  const secrets = new Map<string, string>();
  const pages: URL[] = [];
  const server = vendor();
  const signIns = createSignIns(
    {
      read: ({ id }) => secrets.get(id),
      write: ({ id }, value) => void secrets.set(id, value),
    },
    {
      callback: () => 'http://127.0.0.1:1/oauth/callback',
      openPage: (page) => void pages.push(page),
      fetchFor: () => server.fetch,
    },
  );
  return { signIns, secrets, pages, ...server };
}

test('signing in opens the vendor page and the way back works once', async () => {
  const { signIns, secrets, pages, bodies } = setup();
  await signIns.start(source);
  const [page] = pages;
  assert.equal(page.origin + page.pathname, 'https://id.vendor.com/authorize');
  assert.equal(page.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(secrets.size, 0);

  const back = new URLSearchParams({ state: page.searchParams.get('state') ?? '', code: 'k' });
  await assert.rejects(signIns.finish(new URLSearchParams({ state: 'other', code: 'k' })));
  await signIns.finish(back);
  assert.match(bodies[0], /code_verifier=/);
  await assert.rejects(signIns.finish(back), /no longer waiting/);
});

test('a sign-in that is about to end is renewed once for everyone who asks', async () => {
  const { signIns, pages, bodies } = setup();
  await signIns.start(source);
  const state = pages[0].searchParams.get('state') ?? '';
  await signIns.finish(new URLSearchParams({ state, code: 'k' }));
  const both = await Promise.all([signIns.credential(source), signIns.credential(source)]);
  assert.deepEqual(both, ['access-2', 'access-2']);
  assert.equal(bodies.filter((body) => body.includes('grant_type=refresh_token')).length, 1);
  assert.equal(pages.length, 1);
});

test('a plain key is passed on as it is', async () => {
  const { signIns, secrets } = setup();
  secrets.set('vendor', 'key-1');
  assert.equal(await signIns.credential(source), 'key-1');
});

test('the way in is read from the answer of the server', async () => {
  assert.equal(await accessOf(url, () => vendor().fetch), 'sign-in');
  assert.equal(await accessOf(url, () => vendor({ registration: false }).fetch), 'own-app');
  assert.equal(await accessOf(url, () => async () => json({})), 'open');
  assert.equal(
    await accessOf(
      url,
      () => async (input) => (new URL(input).pathname === '/mcp' ? json({}, 401) : json({}, 404)),
    ),
    'key',
  );
  await assert.rejects(
    accessOf(url, () => async () => json({}, 404)),
    /no MCP server/,
  );
  await assert.rejects(accessOf('https://127.0.0.1/mcp'), /public HTTPS/);
});

test('the vault keeps nothing readable on disk and ties a secret to its address', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'maxelle-vault-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'v.sqlite3');
  const key = Buffer.alloc(32, 7);
  const db = new DatabaseSync(path);
  openVault(db, key).set('a', url, 'very-secret-value');
  assert.equal(openVault(db, key).get('a', url), 'very-secret-value');
  assert.equal(openVault(db, key).get('a', 'https://evil.com/mcp'), undefined);
  assert.equal(openVault(db, Buffer.alloc(32, 8)).get('a', url), undefined);
  db.close();
  assert.ok(!(await readFile(path)).includes('very-secret-value'));

  const memory = new DatabaseSync(':memory:');
  openVault(memory).set('a', url, 'x');
  assert.deepEqual(memory.prepare('SELECT name FROM sqlite_master').all(), []);
});

test('the directory lists only public addresses, the service of that name first', () => {
  const entry = (name: string, address: string, type = 'streamable-http') => ({
    server: { name, title: name, description: 'd', remotes: [{ type, url: address }] },
  });
  const found = decodeDirectory(
    {
      servers: [
        entry('fan', 'https://suno.fan.dev/mcp'),
        entry('local', 'http://localhost/mcp'),
        entry('template', 'https://x.com/{id}/mcp?key=1'),
        entry('own', 'https://api.suno.com/mcp'),
      ],
    },
    'Suno',
  );
  assert.deepEqual(
    found.map((server) => server.name),
    ['own', 'fan'],
  );
});
