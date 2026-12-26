import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { isObject, type JsonObject } from '../integrations/contracts.js';
import { ToolError } from './contracts.js';
import {
  agentSource,
  devToolsPage,
  patiently,
  pause,
  stroke,
  text,
  type PageView,
  type Tab,
} from './page.js';

export type HostCall = (op: string, args?: JsonObject) => Promise<unknown>;

/** Asks the desktop app to act in the web view inside its window. One JSON object per line. */
export function hostChannel(input: Readable, output: Writable): HostCall {
  const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let last = 0;
  const lines = createInterface({ input });
  lines.on('line', (line) => {
    let reply: unknown;
    try {
      reply = JSON.parse(line);
    } catch {
      return;
    }
    if (!isObject(reply)) return;
    const call = waiting.get(Number(reply.id));
    waiting.delete(Number(reply.id));
    if (typeof reply.error === 'string') call?.reject(new Error(reply.error));
    else call?.resolve(reply.value);
  });
  lines.on('close', () => {
    for (const { reject } of waiting.values()) reject(new Error('Maxelle is closing.'));
    waiting.clear();
  });
  return (op, args = {}) =>
    new Promise((resolve, reject) => {
      const id = ++last;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error('The page did not answer.'));
      }, 30_000);
      const settle =
        <T>(done: (value: T) => void) =>
        (value: T) => {
          clearTimeout(timer);
          done(value);
        };
      waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
      output.write(JSON.stringify({ ...args, id, op }) + '\n');
    });
}

/** The web view of the operating system, drawn inside the window of the app. */
export class WebView implements PageView {
  #host: HostCall;
  #page: Pick<PageView, 'evaluate' | 'click' | 'insert' | 'press' | 'screenshot'>;

  constructor(host: HostCall, platform = process.platform) {
    this.#host = host;
    this.#page =
      platform === 'win32'
        ? devToolsPage(async (method, params = {}) => {
            const reply = await host('cdp', { method, params });
            return isObject(reply) ? reply : {};
          })
        : {
            evaluate: async (expression) => {
              // One statement at the end is the answer, as it is over the DevTools protocol.
              const reply: unknown = JSON.parse(
                text(await host('eval', { js: evaluated(expression) })),
              );
              if (!isObject(reply)) return undefined;
              if (typeof reply.error === 'string') throw new ToolError(reply.error);
              return reply.value;
            },
            click: async (x, y) => void (await host('click', { x, y })),
            insert: (value) =>
              this.#page
                .evaluate(`document.execCommand('insertText', false, ${JSON.stringify(value)})`)
                .then(() => {}),
            press: async (name) => void (await host('key', { ...stroke(name) })),
            screenshot: async (width) => text(await host('shot', width ? { width } : {})),
          };
  }

  async #state(): Promise<{ tabs: JsonObject[]; at: number }> {
    const state = await this.#host('state');
    if (!isObject(state) || !Array.isArray(state.tabs)) return { tabs: [], at: -1 };
    const tabs = state.tabs.filter(isObject);
    return { tabs, at: tabs.findIndex((tab) => tab.id === (state.agent ?? state.shown)) };
  }
  async #current(): Promise<JsonObject> {
    const { tabs, at } = await this.#state();
    return tabs[at] ?? {};
  }

  async open(url: string, fresh = false): Promise<void> {
    const before = await this.#current();
    await this.#host('open', { url, fresh });
    const arrived = (tab: JsonObject) =>
      Number(tab.pages ?? 0) > (tab.id === before.id ? Number(before.pages ?? 0) : 0);
    const end = Date.now() + 20_000;
    while (Date.now() < end) {
      await pause(60);
      const tab = await this.#current();
      if (arrived(tab)) {
        await this.loaded(8000);
        // An address the web view refuses leaves an empty page.
        if ((await this.#current()).url !== 'about:blank') return;
        throw new ToolError('The page did not open. Check the address.');
      }
      if (tab.loading) continue;
      // The start of a load can come a moment after the request for it.
      await pause(400);
      const again = await this.#current();
      if (!again.loading && !arrived(again))
        throw new ToolError('The page did not open. Check the address.');
    }
    throw new ToolError('The page took too long to open.');
  }
  async loaded(limit: number): Promise<void> {
    for (const end = Date.now() + limit; Date.now() < end; await pause(60))
      if (!(await this.#current()).loading) return;
  }
  async tabs(): Promise<Tab[]> {
    const { tabs, at } = await this.#state();
    return tabs.map((tab, i) => ({ title: text(tab.title) || text(tab.url), current: i === at }));
  }
  async #tabId(index: number): Promise<unknown> {
    const tab = (await this.#state()).tabs[index];
    if (!tab) throw new ToolError('There is no such tab.');
    return tab.id;
  }
  choose = async (index: number) =>
    void (await this.#host('choose', { tab: await this.#tabId(index) }));
  closeTab = async (index: number) =>
    void (await this.#host('close', { tab: await this.#tabId(index) }));
  rest = () => void this.#host('rest').catch(() => {});
  evaluate = (expression: string) =>
    patiently(
      () => this.#unlessLeft(() => this.#page.evaluate(expression)),
      () => false,
    );
  /** A script gives no answer at all when the page goes away under it. */
  async #unlessLeft<T>(ask: () => Promise<T>): Promise<T> {
    let over = false;
    const start = this.#current();
    const done = ask().finally(() => (over = true));
    const left = async (): Promise<never> => {
      await pause(150);
      const before = await start;
      while (!over) {
        const now = await this.#current();
        if (now.id !== before.id || now.pages !== before.pages) break;
        await pause(100);
      }
      throw new Error('The page changed.');
    };
    const change = left();
    change.catch(() => {});
    return Promise.race([done, change]);
  }
  click = (x: number, y: number) => this.#page.click(x, y);
  insert = (value: string) => this.#page.insert(value);
  press = (name: string) => this.#page.press(name);
  screenshot = (width?: number) => this.#page.screenshot(width);
  /** The page stays on the screen, because the person may be reading it. */
  async close(): Promise<void> {}
}

const evaluated = (expression: string) =>
  `try { ${agentSource} return JSON.stringify({ value: await (${expression}) }); }
  catch (error) { return JSON.stringify({ error: String(error?.message ?? error).split('\\n')[0] || 'The page could not be read.' }); }`;
