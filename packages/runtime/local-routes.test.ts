import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { createLocalOllama } from './local-ollama.js';
import { serveLocal, type LocalServices } from './local-routes.js';

test('local routes want the control token and leave every other path to the service', async (t) => {
  const done: string[] = [];
  const server = createServer((_, response) => response.end('service'));
  serveLocal(server, 'secret', {
    models: {
      list: async () => [],
      download: async (id: unknown) => void done.push('download ' + String(id)),
    },
    ollama: createLocalOllama(async () => {
      throw new Error('not installed');
    }),
    privacy: {},
  } as unknown as LocalServices);
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const ask = (path: string, headers: Record<string, string> = {}, body?: object) =>
    fetch(origin + path, {
      method: body ? 'POST' : 'GET',
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const allowed = { authorization: 'Bearer secret' };
  assert.equal((await ask('/v1/local/models')).status, 401);
  assert.equal((await ask('/v1/local/models', { authorization: 'Bearer secreT' })).status, 401);
  assert.equal((await ask('/v1/local/models', { ...allowed, origin: 'http://x' })).status, 403);
  assert.deepEqual(await (await ask('/v1/local/models', allowed)).json(), {
    models: [],
    ollama: { running: false, models: [] },
  });
  await ask('/v1/local/models/privacy', allowed, { action: 'download' });
  assert.deepEqual(done, ['download privacy']);
  assert.equal((await ask('/v1/local/models/privacy', allowed, { action: 'x' })).status, 400);
  assert.equal(await (await ask('/v1/integrations')).text(), 'service');
});

test('a pull counts its parts, one at a time, and models in the cloud are refused', async () => {
  let release = () => {};
  const held = new Promise<void>((ok) => (release = ok));
  let aborted = false;
  const ollama = createLocalOllama(async () => ({
    list: async () => ({
      models: [
        { name: 'qwen3.5:2b', size: 5 },
        { name: 'big:1t-cloud', size: 1 },
      ],
    }),
    pull: async () =>
      (async function* () {
        yield { digest: 'a', total: 100, completed: 40 };
        yield { digest: 'b', total: 10, completed: 10 };
        yield { digest: 'a', total: 100, completed: 60 };
        await held;
        throw new Error('cut');
      })(),
    delete: async () => ({}),
    abort: () => (aborted = true),
  }));
  await assert.rejects(ollama.pull('x:cloud'), /this computer/);
  await assert.rejects(ollama.pull('../x y'), /this computer/);
  await ollama.pull('qwen3.5:4b');
  await assert.rejects(ollama.pull('qwen3.5:2b'), /already/);
  await new Promise((ok) => setTimeout(ok, 20));
  const state = await ollama.state();
  assert.deepEqual(state.models, [{ name: 'qwen3.5:2b', bytes: 5 }]);
  assert.deepEqual(state.pull, { model: 'qwen3.5:4b', received: 70, total: 110 });
  release();
  await new Promise((ok) => setTimeout(ok, 20));
  assert.match((await ollama.state()).pull!.error!, /stopped/);
  await ollama.pull('qwen3.5:4b');
  ollama.stop();
  assert.equal(aborted, true);
  assert.equal((await ollama.state()).pull, undefined);
});
