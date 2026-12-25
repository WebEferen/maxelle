// The one program in the sandbox where Maxelle works for a person whose computer is off.
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { cloud } from '../sync/cloud.js';
import { home } from './install.js';
import { programPort } from './protocol.js';
import { shift, type Order, type WindowPage } from './worker-shift.js';

const keyFile = home + '/key';
const secret = (await readFile(keyFile, 'utf8').catch(() => '')).trim();
await rm(keyFile, { force: true });
if (secret.length < 32) throw new Error('No key for this session.');

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const digest = (text: string) => createHash('sha256').update(text).digest();
const known = (given: string | undefined) =>
  timingSafeEqual(digest(given ?? ''), digest('Bearer ' + secret));

interface Launcher {
  launch(options: object): Promise<{ newPage(options: object): Promise<WindowPage> }>;
}
const { chromium } = createRequire(home + '/package.json')('playwright-core') as {
  chromium: Launcher;
};

async function begin(order: Order) {
  const { done } = await shift(order, {
    // Memory, so that no snapshot of the sandbox ever holds what can be read here.
    dir: '/dev/shm/maxelle',
    ui: here('./ui'),
    csp: (await readFile(here('./csp.txt'), 'utf8')).trim(),
    runtime: { file: here('./runtime.mjs') },
    async page(timezoneId) {
      const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
      return browser.newPage({
        timezoneId,
        locale: 'en-US',
        reducedMotion: 'reduce',
        viewport: { width: 1280, height: 800 },
      });
    },
    async report(token, body) {
      const answer = await fetch(cloud.origin + '/api/worker', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
      if (answer.status === 401 || answer.status === 403) return false;
      return !answer.ok || ((await answer.json()) as { state?: unknown }).state === 'on';
    },
  });
  void done.finally(() => process.exit(0));
}

let taken = false;
const server = createServer((request, response) => {
  const say = (status: number) => response.writeHead(status).end();
  if (request.method === 'GET' && request.url === '/health') return say(200);
  if (request.method !== 'POST' || request.url !== '/begin') return say(404);
  if (taken || !known(request.headers.authorization)) return say(403);
  taken = true;
  let text = '';
  request.on('data', (chunk: Buffer) => {
    text += chunk;
    if (text.length > 10_000) request.destroy();
  });
  request.on('end', () => {
    Promise.resolve()
      .then(() => begin(JSON.parse(text) as Order))
      .then(
        () => say(204),
        (error: unknown) => {
          // Said without any detail of the work.
          console.error('Begin:', error instanceof Error ? error.name : 'failed');
          say(500);
        },
      );
  });
});
server.listen(programPort, '0.0.0.0');
process.once('SIGTERM', () => process.exit(0));
