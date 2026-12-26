import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { approvalKey } from '../core/decisions.js';
import { liveRequestLife, makeLiveRequest } from '../core/live.js';
import { startServer } from '../integrations/server.js';
import { createApprovals } from './approvals.js';

test('paired phones stay in the vault over a restart, and no route gives a secret back', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'maxelle-approvals-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const vaultKey = randomBytes(32);
  const run = async (work: (call: (path: string, body?: object) => Promise<string>) => unknown) => {
    const app = await startServer({
      dataDir: dir,
      port: 0,
      vaultKey,
      approvals: createApprovals,
    });
    const token = await readFile(join(dir, 'control-token'), 'utf8');
    try {
      await work(async (path, body) => {
        const answer = await fetch(`http://127.0.0.1:${app.address.port}/v1/approvals${path}`, {
          method: body ? 'POST' : 'GET',
          headers: { Authorization: `Bearer ${token.trim()}`, 'Content-Type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        assert.equal(answer.status, 200);
        return answer.text();
      });
    } finally {
      await app.close();
    }
  };
  let secret = '';
  await run(async (call) => {
    const added = JSON.parse(
      await call('/add', { name: 'Phone', computer: { id: 'mac', name: 'Mac' } }),
    ) as { text: string };
    secret = approvalKey(added.text)!.secret;
  });
  await run(async (call) => {
    const listed = await call('');
    assert.match(listed, /"name":"Phone"/);
    assert.ok(!listed.includes(secret));
    const { id } = (JSON.parse(listed) as { phones: { id: string }[] }).phones[0]!;
    assert.equal(await call('/remove', { id }), '{"phones":[]}');
  });
  const stored = await readFile(join(dir, 'integrations.sqlite3'));
  assert.ok(!stored.includes(secret));
});

test('a live view is asked for once, for a short while, and only as allowed', async () => {
  const rows = new Map<string, string>();
  const approvals = createApprovals({
    vault: {
      get: (id) => rows.get(id),
      set: (id, _, value) => void rows.set(id, value),
      delete: (id) => void rows.delete(id),
    },
    durable: true,
  });
  const key = approvalKey(approvals.add({ computer: { id: 'mac', name: 'Mac' } }).text)!;
  const { id } = approvals.view().phones[0]!;
  const ask = (scope: 'window' | 'screen', nonce: string, at = new Date()) =>
    makeLiveRequest(key, scope, nonce, at);
  assert.equal(await approvals.watcher('mac', await ask('window', 'n0')), undefined);
  approvals.allow({ id, watch: true });
  const first = await ask('window', 'n1');
  assert.equal((await approvals.watcher('mac', first))?.phone.name, 'My phone');
  assert.equal(await approvals.watcher('mac', first), undefined);
  assert.equal(await approvals.watcher('mac', await ask('screen', 'n2')), undefined);
  approvals.allow({ id, watch: true, screen: true });
  assert.equal((await approvals.watcher('mac', await ask('screen', 'n3')))?.scope, 'screen');

  assert.equal((await approvals.watcher('mac', await ask('window', 'c1')))?.control, false);
  approvals.allow({ id, watch: true, control: true });
  assert.equal((await approvals.watcher('mac', await ask('window', 'c2')))?.control, true);
  approvals.allow({ id, watch: false, control: true });
  approvals.allow({ id, watch: true, screen: true });
  assert.equal((await approvals.watcher('mac', await ask('window', 'c3')))?.control, false);

  const old = new Date(Date.now() - liveRequestLife - 1000);
  assert.equal(await approvals.watcher('mac', await ask('window', 'n4', old)), undefined);
  const later = new Date(Date.now() + 10 * liveRequestLife);
  assert.equal(await approvals.watcher('mac', await ask('window', 'n5', later)), undefined);
  assert.equal(await approvals.watcher('pc', await ask('window', 'n6')), undefined);
  const stretched = { ...(await ask('window', 'n7')), scope: 'screen' as const };
  assert.equal(await approvals.watcher('mac', stretched), undefined);
  approvals.remove({ id });
  assert.equal(await approvals.watcher('mac', await ask('window', 'n8')), undefined);
});
