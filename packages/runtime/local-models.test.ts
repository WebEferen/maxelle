import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createLocalModels, type LocalModel } from './local-models.js';

const data = randomBytes(200_000);
const sha256 = createHash('sha256').update(data).digest('hex');

async function setup(context: test.TestContext) {
  const asked: string[] = [];
  const server = { hold: false, body: data, away: false };
  const http = createServer((request, response) => {
    asked.push(`${request.url} ${request.headers.range ?? ''}`.trim());
    if (server.away) {
      response.writeHead(302, { location: 'http://example.invalid/elsewhere' }).end();
      return;
    }
    const from = Number(/bytes=(\d+)-/.exec(request.headers.range ?? '')?.[1] ?? 0);
    response.writeHead(from ? 206 : 200);
    if (server.hold) response.write(server.body.subarray(from, from + 50_000));
    else response.end(server.body.subarray(from));
  });
  await new Promise<void>((ok) => http.listen(0, '127.0.0.1', ok));
  const folder = await mkdtemp(join(tmpdir(), 'maxelle-local-models-'));
  const address = http.address() as { port: number };
  const model: LocalModel = {
    id: 'privacy',
    name: 'Test',
    purpose: 'Test',
    licence: 'MIT',
    source: `http://127.0.0.1:${address.port}/owner/model`,
    revision: 'abc',
    files: [{ path: 'onnx/model.onnx', bytes: data.length, sha256 }],
  };
  let free = 1e12;
  const models = createLocalModels(folder, { catalog: [model], free: async () => free });
  context.after(async () => {
    await models.close();
    http.closeAllConnections();
    http.close();
    await rm(folder, { recursive: true, force: true });
  });
  const state = async () => (await models.list())[0]!;
  const until = async (wanted: string) => {
    for (let tries = 0; tries < 200; tries++) {
      if ((await state()).state === wanted) return state();
      await new Promise((ok) => setTimeout(ok, 20));
    }
    assert.fail(`never ${wanted}: ${JSON.stringify(await state())}`);
  };
  return {
    asked,
    server,
    folder,
    models,
    state,
    until,
    setFree: (bytes: number) => (free = bytes),
  };
}

test('a model comes from its pinned revision, pauses, resumes where it was and is removed', async (t) => {
  const { asked, server, folder, models, state, until } = await setup(t);
  assert.equal((await state()).state, 'absent');
  server.hold = true;
  await models.download('privacy');
  for (let tries = 0; (await state()).received < 50_000 && tries < 200; tries++)
    await new Promise((ok) => setTimeout(ok, 20));
  assert.equal((await state()).state, 'downloading');
  assert.equal(await models.folder('privacy'), undefined);
  await models.pause('privacy');
  assert.equal((await state()).state, 'paused');
  server.hold = false;
  await models.download('privacy');
  await until('ready');
  assert.deepEqual(asked, [
    '/owner/model/resolve/abc/onnx/model.onnx',
    '/owner/model/resolve/abc/onnx/model.onnx bytes=50000-',
  ]);
  assert.equal(await models.folder('privacy'), join(folder, 'privacy'));
  await models.remove('privacy');
  assert.deepEqual(await readdir(folder), []);
  assert.equal((await state()).state, 'absent');
});

test('a file with other contents is thrown away, and a cut one is not used', async (t) => {
  const { server, models, until, folder } = await setup(t);
  server.body = randomBytes(data.length);
  await models.download('privacy');
  assert.match((await until('failed')).error!, /not what was expected/);
  assert.deepEqual(await readdir(join(folder, 'privacy', 'onnx')), []);
  server.body = data.subarray(0, 1000);
  await models.download('privacy');
  assert.match((await until('failed')).error!, /connection/);
  assert.equal(await models.folder('privacy'), undefined);
  server.body = data;
  await models.download('privacy');
  await until('ready');
  await writeFile(join(folder, 'privacy', 'onnx', 'model.onnx'), 'short');
  assert.equal(await models.folder('privacy'), undefined);
});

test('nothing starts without disk space, and a redirect to another host is not followed', async (t) => {
  const { asked, server, models, until, setFree } = await setup(t);
  setFree(100_000);
  await assert.rejects(models.download('privacy'), /disk space/);
  assert.deepEqual(asked, []);
  setFree(1e12);
  server.away = true;
  await models.download('privacy');
  await until('failed');
  assert.equal(asked.length, 1);
  await assert.rejects(models.download('other'), /Unknown model/);
});
