import test from 'node:test';
import assert from 'node:assert/strict';
import { cloud } from '../packages/sync/cloud.js';
import { checkStorage } from './storage-check.js';

/** Storage as the service expects it. `open` lets the publishable key through. */
function hosted(open = false) {
  const files = new Map<string, Buffer>();
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    if (url.href === cloud.auth + '/settings') return Response.json({});
    const path = url.pathname.slice(new URL(cloud.storage).pathname.length);
    const sent = async () => Buffer.from(await new Response(init?.body as BodyInit).arrayBuffer());
    const missing = () => Response.json({ statusCode: '404' }, { status: 400 });
    // What a signed address allows needs no key.
    if (url.searchParams.has('token')) {
      const name = path.replace(/^\/object\/(upload\/)?sign\/documents\//, '');
      if (method === 'PUT') {
        const data = await sent();
        if (files.has(name)) return Response.json({}, { status: 409 });
        files.set(name, data);
        return Response.json({});
      }
      const data = files.get(name)!;
      const from = /^bytes=(\d+)-$/.exec(headers.get('range') ?? '')?.[1];
      return new Response(Uint8Array.from(data.subarray(Number(from ?? 0))), {
        status: from ? 206 : 200,
      });
    }
    if (headers.get('apikey') !== 'sb_secret_x' && !open) return Response.json({}, { status: 400 });
    if (path === '/bucket/documents')
      return Response.json({ public: false, file_size_limit: 52_430_200 });
    if (path === '/object/list/documents') return Response.json([...files.keys()]);
    if (path === '/object/documents' && method === 'DELETE') {
      const { prefixes } = JSON.parse(String(init?.body)) as { prefixes: string[] };
      for (const name of prefixes) files.delete(name);
      return Response.json([]);
    }
    const upload = /^\/object\/upload\/sign\/documents\/(.+)$/.exec(path)?.[1];
    if (upload) return Response.json({ url: `/object/upload/sign/documents/${upload}?token=t` });
    const signed = /^\/object\/sign\/documents\/(.+)$/.exec(path)?.[1];
    if (signed) return Response.json({ signedURL: `/object/sign/documents/${signed}?token=t` });
    const info = /^\/object\/info\/documents\/(.+)$/.exec(path)?.[1];
    if (info) return files.has(info) ? Response.json({ size: files.get(info)!.length }) : missing();
    const object = /^\/object\/(?:authenticated\/|public\/)?documents\/(.+)$/.exec(path)?.[1];
    if (object && method === 'POST') files.set(object, await sent());
    if (object) return files.has(object) ? Response.json({}) : missing();
    return Response.json({}, { status: 404 });
  };
  return { files, request };
}

test('a closed bucket passes, and nothing is left behind', async () => {
  const { files, request } = hosted();
  const checks = await checkStorage('sb_secret_x', 'sb_publishable_x', request);
  assert.deepEqual(
    checks.filter(({ passed }) => !passed),
    [],
  );
  assert.equal(files.size, 0);
  assert.ok(checks.every(({ name }) => !/sb_|https?:|check\//.test(name)));
});

test('an open bucket fails, and the objects are still removed', async () => {
  const { files, request } = hosted(true);
  const failed = (await checkStorage('sb_secret_x', 'sb_publishable_x', request))
    .filter(({ passed }) => !passed)
    .map(({ name }) => name);
  for (const part of ['see the bucket', 'lists nothing', 'read the object', 'write', 'delete'])
    assert.ok(
      failed.some((name) => name.includes(part)),
      part,
    );
  assert.equal(files.size, 0);
});

test('no answer is never a pass', async () => {
  const checks = await checkStorage('sb_secret_x', 'sb_publishable_x', () =>
    Promise.reject(new Error('https://somewhere secret')),
  );
  assert.ok(checks.every(({ passed }) => !passed));
});
