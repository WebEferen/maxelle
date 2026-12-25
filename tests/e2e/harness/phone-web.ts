/** The phone app as its web export, signed in and talking to the same stand-in as the computer. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloud as service } from '../../../packages/sync/cloud.js';
import { engine } from './app.js';
import type { FakeCloud } from './cloud.js';
import { serve } from './serve.js';

const built = fileURLToPath(new URL('../../../mobile-web/', import.meta.url));
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
};

/** A session of the sign-in, without going through the browser of a phone. */
async function session(cloud: FakeCloud, person: string) {
  const email = person + '@example.com';
  const ask = (path: string, body: object) =>
    cloud.auth.handle(service.auth + path, {
      headers: { apikey: service.publishableKey },
      body: JSON.stringify(body),
    })!;
  ask('/otp', { email, create_user: true });
  const answer = await ask('/verify', { email, type: 'email', token: cloud.auth.codeFor(email) });
  const { access_token, refresh_token, user } = (await answer.json()) as {
    access_token: string;
    refresh_token: string;
    user: { id: string };
  };
  return {
    user: user.id,
    label: email,
    access: access_token,
    refresh: refresh_token,
    expires: Date.now() + 3_600_000,
    provider: 'supabase',
  };
}

export async function openPhoneWeb(
  cloud: FakeCloud,
  person: string,
  code: string,
  viewport = { width: 390, height: 844 },
) {
  const files = await serve(async (request, _body, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url!, 'http://x').pathname));
    // Every address of the app is the one page; its router reads the rest.
    const name = extname(path) ? path : 'index.html';
    const data = await readFile(join(built, name)).catch(() => undefined);
    if (!data) return response.writeHead(404).end();
    response.writeHead(200, { 'Content-Type': types[extname(name)] ?? 'application/octet-stream' });
    response.end(data);
  });
  const context = await (
    await engine()
  ).newContext({
    viewport,
    reducedMotion: 'reduce',
    locale: 'en-US',
    timezoneId: 'UTC',
  });
  const outside: string[] = [];
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': '*',
  };
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname === '127.0.0.1') return route.continue();
    const stand = cloud.routes[url.origin];
    if (!stand) {
      outside.push(url.href);
      return route.abort();
    }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const data = request.postDataBuffer();
    const response = await fetch(stand + url.pathname + url.search, {
      method: request.method(),
      headers: await request.allHeaders(),
      ...(data ? { body: new Uint8Array(data) } : {}),
    });
    await route.fulfill({
      status: response.status,
      headers: { ...cors, 'content-type': response.headers.get('content-type') ?? '' },
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await context.routeWebSocket(/\/realtime\/v1\//, (socket) => {
    const url = new URL(socket.url());
    const stand = cloud.routes[url.origin.replace(/^ws/, 'http')];
    if (!stand) return void outside.push(url.href);
    const server = new WebSocket(stand.replace(/^http/, 'ws') + url.pathname + url.search);
    const waiting: (string | Buffer)[] = [];
    server.onopen = () => waiting.splice(0).forEach((data) => server.send(data));
    server.onmessage = ({ data }) => socket.send(String(data));
    socket.onMessage((data) =>
      server.readyState === WebSocket.OPEN ? server.send(data) : void waiting.push(data),
    );
    socket.onClose(() => server.close());
  });
  const saved = await session(cloud, person);
  await context.addInitScript(
    ({ saved, code }) => {
      // A sandboxed frame of the app has no storage to sign in.
      if (window !== top || sessionStorage.getItem('maxelle.account.session')) return;
      sessionStorage.setItem('maxelle.account.session', JSON.stringify(saved));
      sessionStorage.setItem('maxelle.account.code', JSON.stringify(code));
    },
    { saved, code },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(files.url);
  return {
    page,
    errors,
    async close() {
      await context.close();
      await files.close();
      assert.deepEqual(outside, [], 'The phone tried to reach the internet.');
    },
  };
}
