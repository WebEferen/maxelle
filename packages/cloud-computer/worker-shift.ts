/** One stretch of work: the runtime, the window of the app without a screen, and when to stop. */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import {
  asksWait,
  claimedAsks,
  cloudAnswers,
  createWorkspace,
  nextRunOn,
  parseWorkspace,
  setSettings,
  wireWorkspace,
  type Workspace,
} from '../core/index.js';
import { fallbackModel } from '../../apps/desktop/ui/views/models.js';
import { billingOf } from '../sync/plan.js';
import { workerHost, type LocalService, type WorkerHost } from './worker-host.js';

export interface Order {
  code: string;
  token: string;
  zone: string;
  device: { id: string; name: string };
}
/** The part of the browser this needs, so nothing else depends on where it comes from. */
export interface WindowPage {
  exposeFunction(name: string, run: (...args: never[]) => unknown): Promise<void>;
  addInitScript(script: string): Promise<void>;
  goto(url: string): Promise<unknown>;
  on(event: 'crash' | 'pageerror', run: (error?: Error) => void): unknown;
}
export interface ShiftOptions {
  /** Where everything readable is kept. Has to be memory, not a disk that is saved. */
  dir: string;
  /** The built window of the app. */
  ui: string;
  runtime: {
    file: string;
    args?: string[];
    env?: Record<string, string>;
    port?: () => Promise<number>;
  };
  page(zone: string): Promise<WindowPage>;
  csp: string;
  /** Tells the service that this still works, or that it is done. */
  report(token: string, body: { step: 'using' } | { step: 'rest'; due?: string }): Promise<boolean>;
  idleMs?: number;
  lookMs?: number;
  usingMs?: number;
}

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};
async function serveWindow(folder: string, csp: string) {
  const server = createServer((request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url!, 'http://x').pathname));
    const file = join(folder, path === '/' ? 'index.html' : path);
    readFile(file).then(
      (data) =>
        response
          .writeHead(200, {
            'Content-Type': types[extname(file)] ?? 'application/octet-stream',
            'Content-Security-Policy': csp,
          })
          .end(data),
      () => response.writeHead(404).end(),
    );
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => void (server.closeAllConnections(), server.close()),
  };
}

async function startRuntime({ dir, runtime }: ShiftOptions, zone: string) {
  const data = join(dir, 'integrations');
  await mkdir(data, { recursive: true, mode: 0o700 });
  const child = spawn(process.execPath, [...(runtime.args ?? []), runtime.file], {
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      TMPDIR: dir,
      TZ: zone,
      MAXELLE_INTEGRATIONS_DIR: data,
      MAXELLE_NATIVE_CHILD: '1',
      MAXELLE_CLOUD_WORKER: '1',
      ...runtime.env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const gone = new Promise<void>((done) => child.once('exit', () => done()));
  let said = '';
  let port = 47831;
  await new Promise<void>((ready, failed) => {
    const late = setTimeout(() => failed(new Error('The runtime did not start.')), 60_000);
    const look = () => {
      if (!said.includes('MAXELLE_RUNTIME_READY')) return;
      clearTimeout(late);
      ready();
    };
    child.stdout.on('data', (chunk: Buffer) => {
      said = (said + chunk).slice(-4000);
      look();
    });
    // Only tests move the port. Nothing of what is said is kept.
    child.stderr.on('data', (chunk: Buffer) => {
      const moved = /"port":(\d+)/.exec(String(chunk))?.[1];
      if (moved) port = Number(moved);
    });
    void gone.then(() => failed(new Error('The runtime stopped.')));
    child.stdin.write(randomBytes(32).toString('hex') + '\n');
  });
  const token = (await readFile(join(data, 'control-token'), 'utf8')).trim();
  return {
    service: { origin: `http://127.0.0.1:${port}`, token } satisfies LocalService,
    gone,
    async stop() {
      child.stdin.end();
      const late = setTimeout(() => child.kill('SIGKILL'), 5000);
      await gone;
      clearTimeout(late);
    },
  };
}

/** The copy is read before the window opens, so it never starts as a new person's app. */
async function firstCopy(host: WorkerHost): Promise<unknown> {
  const empty = wireWorkspace(createWorkspace());
  const answer = (await host.request({
    method: 'POST',
    path: '/v1/account/sync',
    body: { workspace: empty },
  })) as { ticket: string; workspace?: unknown; billing?: unknown };
  if (!answer.workspace) throw new Error('There is no synced copy.');
  await host.request({
    method: 'POST',
    path: '/v1/account/keep',
    body: { ticket: answer.ticket },
  });
  // The default model is a choice of each device, so this one makes its own.
  const provider = billingOf(answer.billing)?.models
    ? 'maxelle'
    : (['openai', 'gemini'] as const).find((name) => host.hasKey(name));
  if (!provider) throw new Error('There is no model to work with.');
  const copy = parseWorkspace(answer.workspace);
  return wireWorkspace(setSettings(copy, { provider, model: fallbackModel(provider) }));
}

/** Whether something is left that only this one does. */
export function hasWork(state: Workspace, device: string): boolean {
  return (
    asksWait(state, new Date(), cloudAnswers(state, new Date(), 0)) ||
    claimedAsks(state, device).length > 0 ||
    state.rooms.some(({ team }) => team?.state === 'working' && team.by === device)
  );
}

/** Works until nothing is left, the hours are used up or the person turned it off. */
export async function shift(order: Order, options: ShiftOptions) {
  const { idleMs = 3 * 60_000, lookMs = 5000, usingMs = 3 * 60_000 } = options;
  process.env.TZ = order.zone;
  await mkdir(options.dir, { recursive: true, mode: 0o700 });
  const runtime = await startRuntime(options, order.zone);
  const window = await serveWindow(options.ui, options.csp);
  const host = workerHost(runtime.service);
  let over: () => void = () => {};
  const stopped = new Promise<void>((done) => (over = done));
  const clean = async () => {
    window.close();
    await runtime.stop();
    await rm(options.dir, { recursive: true, force: true });
  };
  try {
    const begun = await fetch(runtime.service.origin + '/v1/account/begin', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${runtime.service.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        code: order.code,
        token: order.token,
        device: order.device,
        hours: 24,
      }),
    });
    if (!begun.ok) throw new Error('The runtime did not take the order.');
    host.workspace = await firstCopy(host);
    const page = await options.page(order.zone);
    page.on('crash', () => over());
    await page.exposeFunction('__host', ((command: string, args?: Record<string, unknown>) =>
      host.invoke(command, args)) as (...args: never[]) => unknown);
    await page.addInitScript(`window.__TAURI__ = {
      core: { invoke: (command, args) => window.__host(command, args) },
      event: { listen: async () => {} },
    };`);
    await page.goto(window.url);
  } catch (error) {
    await clean();
    throw error;
  }
  void runtime.gone.then(() => over());

  const { id } = order.device;
  const state = () => parseWorkspace(host.workspace);
  const started = Date.now();
  let told = started;
  const work = (async () => {
    let quit = false;
    void stopped.then(() => (quit = true));
    let busy = started;
    while (!quit) {
      await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, lookMs))]);
      if (quit) break;
      if (hasWork(state(), id)) busy = Date.now();
      busy = Math.max(busy, host.lastWork());
      if (Date.now() - busy > idleMs) break;
      if (Date.now() - told < usingMs) continue;
      told = Date.now();
      // Turned off or out of hours. Without an answer the sandbox ends by itself.
      if (!(await options.report(order.token, { step: 'using' }).catch(() => true))) break;
    }
    const due = nextRunOn(state(), id);
    await clean();
    await options.report(order.token, { step: 'rest', ...(due ? { due } : {}) }).catch(() => false);
  })();
  return { host, stop: () => over(), done: work };
}
