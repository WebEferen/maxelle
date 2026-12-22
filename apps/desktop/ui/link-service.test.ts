import assert from 'node:assert/strict';
import test from 'node:test';
import type { ConnectorCatalogEntry } from '@maxelle/integrations/contracts';
import { knownServices, linkService, type Request } from './link-service.js';

const entry = (id: string, name: string, url = ''): ConnectorCatalogEntry => ({
  id,
  name,
  kind: 'mcp',
  url,
  description: '',
  requiresToken: true,
  access: 'key',
  category: 'work',
});
const catalog = [
  entry('github', 'GitHub MCP', 'https://api.githubcopilot.com/mcp/'),
  entry('gmail', 'Gmail', 'https://gmailmcp.googleapis.com/mcp/v1'),
  entry('google-calendar', 'Google Calendar', 'https://calendarmcp.googleapis.com/mcp/v1'),
  entry('apple-calendar', 'Apple Calendar'),
];

test('people name services loosely', () => {
  const ids = (name: string) => knownServices(catalog, name).map((item) => item.id);
  assert.deepEqual(ids('Github integration'), ['github']);
  assert.deepEqual(ids('google'), ['gmail', 'google-calendar']);
  assert.deepEqual(ids('Calendar'), ['google-calendar', 'apple-calendar']);
  assert.deepEqual(ids('Higgsfield MCP'), []);
  assert.deepEqual(ids('mcp'), []);
});

function service(ok: boolean, installed: { id: string; url: string }[] = []) {
  const calls: string[] = [];
  const request: Request = async (method, path) => {
    calls.push(method + ' ' + path);
    if (path.endsWith('/test')) return { ok, detail: ok ? 'Connected.' : 'Rejected.' };
    const record = (id: string, url: string) => ({
      id,
      name: 'A',
      kind: 'mcp',
      provider: 'custom',
      url,
      hasToken: false,
      webhookPath: null,
    });
    if (method === 'GET')
      return { catalog: [], integrations: installed.map(({ id, url }) => record(id, url)) };
    return method === 'POST'
      ? { integration: record('custom-1', 'https://a.com/mcp') }
      : { removed: true };
  };
  return { request, calls };
}
const target = { provider: 'custom', name: 'A', url: 'https://a.com/mcp' };
const steps = { waiting() {}, cancelled: () => false };

test('a new connection that does not work is taken away, an older one stays', async () => {
  const fresh = service(false);
  await assert.rejects(linkService(fresh.request, target, { kind: 'none' }, steps), /Rejected/);
  assert.ok(fresh.calls.at(-1)?.startsWith('DELETE /v1/integrations/custom-'));
  const old = service(false, [{ id: 'custom-1', url: target.url }]);
  await assert.rejects(linkService(old.request, target, { kind: 'none' }, steps), /Rejected/);
  assert.ok(!old.calls.some((call) => call.startsWith('DELETE')));
  assert.equal(
    (await linkService(service(true).request, target, { kind: 'none' }, steps)).detail,
    'Connected.',
  );
});
