import { isObject, type JsonObject } from '../integrations/contracts.js';
import { ToolError } from './contracts.js';
import { pageAgent } from './page-script.js';

export interface Tab {
  title: string;
  current: boolean;
}
/** One web page and the ways to act in it, whatever program draws it. */
export interface PageView {
  /** Runs in a world of its own, which the page cannot see. */
  evaluate(expression: string): Promise<unknown>;
  open(url: string, fresh?: boolean): Promise<void>;
  /** Waits for a page that is still loading. */
  loaded?(limit: number): Promise<void>;
  click(x: number, y: number): Promise<void>;
  insert(text: string): Promise<void>;
  /** Such as Enter or ctrl+a. */
  press(name: string): Promise<void>;
  /** JPEG, base64. About as wide as asked, where the program can do that. */
  screenshot(width?: number): Promise<string>;
  /** What happened that the page itself does not show. */
  notes?(): string[];
  tabs(): Promise<Tab[]>;
  choose(index: number): Promise<void>;
  closeTab(index: number): Promise<void>;
  /** The task is over. */
  rest?(): void;
  close(): Promise<void>;
}

export const agentSource = `(${pageAgent.toString()})();`;
export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** A navigation replaces the page under a running script, so a few more attempts are normal. */
export async function patiently<T>(work: () => Promise<T>, over: () => boolean): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ToolError || attempt >= 4 || over()) throw error;
      await pause(120);
    }
  }
}

const keys: Record<string, [string, number]> = {
  enter: ['Enter', 13],
  escape: ['Escape', 27],
  tab: ['Tab', 9],
  backspace: ['Backspace', 8],
  delete: ['Delete', 46],
  space: [' ', 32],
  up: ['ArrowUp', 38],
  down: ['ArrowDown', 40],
  left: ['ArrowLeft', 37],
  right: ['ArrowRight', 39],
  home: ['Home', 36],
  end: ['End', 35],
  pageup: ['PageUp', 33],
  pagedown: ['PageDown', 34],
};
export interface Stroke {
  key: string;
  code: number;
  named: boolean;
  modifiers: { alt: boolean; ctrl: boolean; meta: boolean; shift: boolean };
}
export function stroke(name: string): Stroke {
  const parts = name
    .toLowerCase()
    .split('+')
    .map((part) => part.trim());
  const main = parts.pop() ?? '';
  const known = keys[main];
  if (!known && main.length !== 1) throw new ToolError(`Unknown key "${name}".`);
  const [key, code] = known ?? [main, main.toUpperCase().charCodeAt(0)];
  const has = (...names: string[]) => parts.some((part) => names.includes(part));
  return {
    key,
    code,
    named: !!known,
    modifiers: {
      alt: has('alt'),
      ctrl: has('ctrl', 'control'),
      meta: has('meta', 'cmd'),
      shift: has('shift'),
    },
  };
}

type Send = (method: string, params?: JsonObject) => Promise<JsonObject>;

/** The same page over the DevTools protocol, which Chromium and WebView2 both speak. */
export function devToolsPage(send: Send) {
  return {
    async evaluate(expression: string): Promise<unknown> {
      const { frameTree } = await send('Page.getFrameTree');
      const frame = isObject(frameTree) && isObject(frameTree.frame) ? frameTree.frame.id : '';
      const { executionContextId } = await send('Page.createIsolatedWorld', {
        frameId: frame,
        worldName: 'maxelle',
      });
      const reply = await send('Runtime.evaluate', {
        expression: agentSource + expression,
        contextId: executionContextId,
        awaitPromise: true,
        returnByValue: true,
      });
      if (isObject(reply.exceptionDetails)) {
        const { exception } = reply.exceptionDetails;
        const message = isObject(exception) ? text(exception.description).split('\n')[0] : '';
        throw new ToolError(message.replace(/^Error: /, '') || 'The page could not be read.');
      }
      return isObject(reply.result) ? reply.result.value : undefined;
    },
    async click(x: number, y: number): Promise<void> {
      const at = { x, y, button: 'left', clickCount: 1 };
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
    },
    insert: async (value: string) => void (await send('Input.insertText', { text: value })),
    async press(name: string): Promise<void> {
      const { key, code, named, modifiers: m } = stroke(name);
      const modifiers = (m.alt ? 1 : 0) | (m.ctrl ? 2 : 0) | (m.meta ? 4 : 0) | (m.shift ? 8 : 0);
      const typed = key === 'Enter' ? '\r' : key.length === 1 && !(modifiers & 7) ? key : undefined;
      const base = {
        key,
        code: named ? key : undefined,
        windowsVirtualKeyCode: code,
        modifiers,
      };
      await send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        ...base,
        ...(typed ? { text: typed } : {}),
      });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    },
    async screenshot(): Promise<string> {
      const { data } = await send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 60,
        optimizeForSpeed: true,
      });
      return text(data);
    },
  };
}
