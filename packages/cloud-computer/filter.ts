import { isObject, type JsonObject } from '../integrations/contracts.js';
import { refusedUrl } from './address.js';

/** The DevTools methods packages/control uses, and the only parameters each may carry. */
const allowed: Record<string, readonly string[]> = {
  'Browser.setDownloadBehavior': ['behavior'],
  'Target.setDiscoverTargets': ['discover'],
  'Target.setAutoAttach': ['autoAttach', 'waitForDebuggerOnStart', 'flatten'],
  'Target.createTarget': ['url'],
  'Target.closeTarget': ['targetId'],
  'Target.activateTarget': ['targetId'],
  'Page.enable': [],
  'Page.navigate': ['url'],
  'Page.getFrameTree': [],
  'Page.createIsolatedWorld': ['frameId', 'worldName'],
  'Page.captureScreenshot': ['format', 'quality', 'optimizeForSpeed'],
  'Page.handleJavaScriptDialog': ['accept'],
  'Runtime.evaluate': ['expression', 'contextId', 'awaitPromise', 'returnByValue'],
  'Input.dispatchMouseEvent': ['type', 'x', 'y', 'button', 'clickCount'],
  'Input.dispatchKeyEvent': ['type', 'key', 'code', 'windowsVirtualKeyCode', 'modifiers', 'text'],
  'Input.insertText': ['text'],
};
export const allowedEvents = new Set([
  'Target.attachedToTarget',
  'Target.detachedFromTarget',
  'Target.targetInfoChanged',
  'Page.javascriptDialogOpening',
]);

export type Checked = { params: JsonObject } | { refused: string };

export function checkCommand(method: string, given: unknown): Checked {
  const names = Object.hasOwn(allowed, method) ? allowed[method] : undefined;
  if (!names) return { refused: `${method} is not allowed here.` };
  const source = isObject(given) ? given : {};
  if (Object.keys(source).some((key) => !names.includes(key)))
    return { refused: `${method} was called with a parameter that is not allowed.` };
  if (method === 'Browser.setDownloadBehavior' && source.behavior !== 'deny')
    return { refused: 'Downloads are not allowed.' };
  if (method === 'Target.createTarget' && source.url !== 'about:blank')
    return { refused: 'A new tab starts empty.' };
  if (method === 'Page.navigate') {
    const refused = refusedUrl(String(source.url ?? ''));
    if (refused) return { refused };
  }
  // Without one, a script would run in the page's own world.
  if (method === 'Runtime.evaluate' && typeof source.contextId !== 'number')
    return { refused: 'Scripts run only in a world of their own.' };
  return { params: source };
}

const shortest = 4;

/** What the person typed during take-over, kept in memory only, to keep it from the agent. */
export class Private {
  #values = new Set<string>();
  #pattern: RegExp | undefined;

  add(value: string): void {
    const text = value.trim();
    if (text.length < shortest || this.#values.has(text)) return;
    // Typing gives a longer value each time, and the longer one covers the shorter.
    for (const earlier of this.#values)
      if (text.startsWith(earlier) && text.length - earlier.length === 1)
        this.#values.delete(earlier);
    this.#values.add(text);
    const forms = [...this.#values].flatMap((entry) => {
      const encoded = encodeURIComponent(entry);
      return [entry, encoded, encoded.replaceAll('%20', '+')];
    });
    this.#pattern = new RegExp(
      [...new Set(forms)]
        .sort((a, b) => b.length - a.length)
        .map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'))
        .join('|'),
      'gi',
    );
  }

  hide(value: unknown): unknown {
    if (!this.#pattern) return value;
    if (typeof value === 'string') return value.replace(this.#pattern, '[typed by the person]');
    if (Array.isArray(value)) return value.map((entry) => this.hide(entry));
    if (!isObject(value)) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        // The protocol itself has to survive, whatever somebody typed.
        key === 'type' || key.endsWith('Id') ? entry : this.hide(entry),
      ]),
    );
  }
}
