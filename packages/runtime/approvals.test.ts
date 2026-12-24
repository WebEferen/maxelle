import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { approvalKey } from '../core/decisions.js';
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
