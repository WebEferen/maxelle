/** One computer with the app on it: runtime, fake host and the window in WebKit. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { webkit, type Browser, type BrowserContext, type Page } from 'playwright';
import { wireWorkspace, parseWorkspace, type Workspace } from '../../../packages/core/index.js';
import type { FakeCloud } from './cloud.js';
import { fakeHost, type FakeHost } from './host.js';
import { fakeMail, mailOrigin, mailUrl, type FakeMail } from './mail.js';
import { fakeModel, type FakeModel } from './model.js';
import { startRuntime, type Runtime } from './runtime.js';
import { key } from './seed.js';
import { serveWindow } from './web.js';

export interface Options {
  /** The commands of a chat that works in a folder really run. */
  programs?: boolean;
  /** Address of a fake that answers the calendar scripts of macOS. */
  calendar?: string;
  /** The screen of this computer is a picture that never changes. */
  screen?: boolean;
  /** Programs on this computer, as scripts. Without any, none is found. */
  installed?: Record<string, string>;
  /** A folder with `owner/name.git` in it, for git to reach in place of github.com. */
  github?: string;
  /** More outside services with a fake, by their origin. */
  routes?: Record<string, string>;
  /** Nothing is a first start. */
  workspace?: Workspace;
  cloud?: FakeCloud;
  /** Connects the mail service before the window opens. */
  mail?: boolean;
  width?: number;
  height?: number;
  /** A clock that stands still, for pictures. */
  now?: Date;
}

export interface App {
  page: Page;
  model: FakeModel;
  mail: FakeMail;
  runtime: Runtime;
  host: FakeHost;
  /** Errors on the console of the window. */
  errors: string[];
  workspace(): Workspace;
  /** Calls the runtime past the window, to set a state up. */
  api(method: string, path: string, body?: object): Promise<Record<string, unknown>>;
  /** Finishes a sign-in in the browser the runtime asked for, as this person. */
  agreeInBrowser(person: string): Promise<void>;
  close(): Promise<void>;
}

let browser: Promise<Browser> | undefined;
export const engine = () => (browser ??= webkit.launch());
/** Lets the process of a test file end. */
export async function closeBrowser(): Promise<void> {
  await (await browser)?.close();
  browser = undefined;
}

export async function openApp(options: Options = {}): Promise<App> {
  const model = await fakeModel();
  const mail = await fakeMail();
  const window_ = await serveWindow();
  const runtime = await startRuntime(
    {
      'https://api.openai.com': model.url,
      [mailOrigin]: mail.url,
      ...options.cloud?.routes,
      ...options.routes,
    },
    options.programs,
    options.calendar,
    options.screen,
    options.installed,
    options.github,
  );
  const host = fakeHost(
    runtime,
    options.workspace ? { workspace: wireWorkspace(options.workspace), key } : { workspace: null },
  );
  const api: App['api'] = (method, path, body) =>
    host.invoke('runtime_request', { method, path, body: body ?? null }) as Promise<
      Record<string, unknown>
    >;
  if (options.mail)
    await api('POST', '/v1/integrations', {
      id: 'mail',
      name: 'Mail',
      provider: 'custom',
      kind: 'mcp',
      url: mailUrl,
    });

  const context: BrowserContext = await (
    await engine()
  ).newContext({
    viewport: { width: options.width ?? 1440, height: options.height ?? 900 },
    reducedMotion: 'reduce',
    locale: 'en-US',
    timezoneId: 'UTC',
  });
  const outside: string[] = [];
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    // A blob address is the app's own memory.
    if (url.hostname === '127.0.0.1' || url.protocol === 'blob:') return route.continue();
    outside.push(url.href);
    return route.abort();
  });
  await context.exposeFunction('__host', (command: string, args?: Record<string, unknown>) =>
    host.invoke(command, args),
  );
  await context.addInitScript(() => {
    const call = (window as unknown as { __host(c: string, a?: object): Promise<unknown> }).__host;
    window.__TAURI__ = {
      core: { invoke: (command, args) => call(command, args) },
      event: { listen: async () => {} },
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  if (options.now) await page.clock.setFixedTime(options.now);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(window_.url);
  await page.locator('.workspace-shell, .onboarding').first().waitFor();

  return {
    page,
    model,
    mail,
    runtime,
    host,
    errors,
    api,
    workspace: () => parseWorkspace(host.workspace),
    async agreeInBrowser(person) {
      const asked = runtime.opened.findLast((page) => page.startsWith('https:'));
      assert.ok(asked && options.cloud, 'No sign-in page was asked for.');
      const back = new URL(asked).searchParams.get('redirect_to')!.split('?')[0]!;
      const done = await fetch(`${back}?${options.cloud.auth.consent(asked, person)}`);
      assert.equal(done.status, 200, await done.text());
    },
    /** Also the guard: nothing may have tried to leave this computer. */
    async close() {
      await context.close();
      await runtime.stop();
      await Promise.all([model.close(), mail.close(), window_.close()]);
      assert.deepEqual(
        [...runtime.blocked, ...outside],
        [],
        'Something tried to reach the internet.',
      );
    },
  };
}

/** What every screen has to hold. Returns what is wrong with it, in words. */
export async function faults(page: Page, off: string[] = []): Promise<string[]> {
  const found: string[] = [];
  const axe = await readFile(new URL(import.meta.resolve('axe-core/axe.min.js')), 'utf8');
  await page.evaluate(axe);
  const violations = await page.evaluate(async (off) => {
    const { axe } = window as unknown as {
      axe: {
        run(options: object): Promise<{
          violations: { id: string; nodes: { target: string[] }[] }[];
        }>;
      };
    };
    const rules = Object.fromEntries(off.map((rule) => [rule, { enabled: false }]));
    return (await axe.run({ rules })).violations.map(
      (v) => `axe ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
    );
  }, off);
  found.push(...violations);
  const wider = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (wider > 0) found.push(`the page scrolls sideways by ${wider}px`);
  return found;
}

/** Walks a few stops with the keyboard. Each one has to look different while it has the focus. */
export async function unseenFocus(page: Page, stops = 8): Promise<string[]> {
  const unseen: string[] = [];
  // Safari, and so this engine on a Mac, leaves buttons out of the plain Tab order.
  const tab = process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
  for (let stop = 0; stop < stops; stop++) {
    await page.keyboard.press(tab);
    const name = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (!element || element === document.body) return '';
      const look = () =>
        [element, element.parentElement!, element.parentElement!.parentElement ?? element]
          .flatMap((node) =>
            ['', '::before', '::after'].map((part) => getComputedStyle(node, part)),
          )
          .map(
            (style) =>
              `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor} ${style.boxShadow} ${style.borderColor} ${style.backgroundColor} ${style.opacity} ${style.textDecorationLine}`,
          )
          .join('|');
      const focused = look();
      element.blur();
      const blurred = look();
      element.focus({ focusVisible: true } as FocusOptions);
      return focused === blurred
        ? `${element.tagName.toLowerCase()}.${element.className} "${element.textContent?.trim().slice(0, 30)}"`
        : '';
    });
    if (name) unseen.push(name);
  }
  return unseen;
}
