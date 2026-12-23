import test from 'node:test';
import assert from 'node:assert/strict';
import { mcpOperation } from './mcp.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hasGoogleApp, readGoogleApp } from './google-app.js';

test('the Google app comes from a packaged file, and without a whole one there is none', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'maxelle-google-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'google-app.json');
  assert.equal(hasGoogleApp(readGoogleApp(file)), false);
  await writeFile(file, '{"clientId":"id"}');
  assert.equal(hasGoogleApp(readGoogleApp(file)), false);
  await writeFile(file, '{"clientId":"id","clientSecret":"s"}');
  assert.deepEqual(readGoogleApp(file), { clientId: 'id', clientSecret: 's' });
});

test('a refusal from Google says what to change and never repeats the server', async () => {
  const refuse = (code: number, text: string, url = 'https://gmailmcp.googleapis.com/mcp/v1') =>
    mcpOperation({ provider: 'gmail', url }, 'token', 'test', {}, async () => {
      throw Object.assign(new Error('Error POSTing to endpoint: ' + text), { code });
    }).then(
      () => '',
      (error: Error) => error.message,
    );
  assert.match(await refuse(403, '{"reason":"SERVICE_DISABLED"} secret'), /enable its API/);
  assert.match(await refuse(401, 'secret'), /AI-powered agent/);
  assert.match(await refuse(403, 'secret'), /allow everything/);
  assert.match(await refuse(401, 'secret', 'https://example.org/mcp'), /Connect it again/);
  assert.match(await refuse(500, 'secret'), /MCP request failed/);
  for (const code of [401, 403, 500]) assert.doesNotMatch(await refuse(code, 'secret'), /secret/);
});

test('an approved act that fails says why, and an odd answer after it was done is not a failure', async () => {
  const send = (callTool: () => Promise<unknown>) =>
    mcpOperation(
      { provider: 'gmail', url: 'https://gmailmcp.googleapis.com/mcp/v1' },
      'token',
      'act',
      { name: 'send_message', arguments: {} },
      async () => ({
        listTools: async () => ({ tools: [{ name: 'send_message' }] }),
        callTool,
        close: async () => {},
      }),
    );
  const fail = (message: string) => async () => {
    throw Object.assign(new Error(message), { code: -32603 });
  };
  await assert.rejects(send(fail('Quota\nexceeded')), /did not do it: Quota exceeded/);
  await assert.rejects(
    send(async () => ({ isError: true, content: [{ type: 'text', text: 'Mail is off' }] })),
    /did not do it: Mail is off/,
  );
  assert.deepEqual(
    await send(fail("Structured content does not match the tool's output schema: x")),
    { result: {} },
  );
});
