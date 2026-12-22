import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isObject, type JsonObject } from '../integrations/contracts.js';
import { Cdp } from './cdp.js';
import { ToolError, type ControlContext, type ControlTool, type ToolOutput } from './contracts.js';
import { isSecretField, looksLasting } from './guard.js';
import { pageAgent } from './page-script.js';

/** Chromium browsers people already have. Each run uses Maxelle's own profile in one of them. */
export function browserPaths(platform = process.platform, env = process.env): string[] {
  if (platform === 'darwin')
    return ['/Applications', join(homedir(), 'Applications')].flatMap((root) =>
      ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium'].map((name) =>
        join(root, name + '.app', 'Contents/MacOS', name),
      ),
    );
  if (platform === 'win32')
    return [env['PROGRAMFILES'], env['PROGRAMFILES(X86)'], env['LOCALAPPDATA']]
      .filter((root) => root !== undefined)
      .flatMap((root) =>
        [
          'Google/Chrome/Application/chrome.exe',
          'Microsoft/Edge/Application/msedge.exe',
          'BraveSoftware/Brave-Browser/Application/brave.exe',
        ].map((path) => join(root, path)),
      );
  return [
    'google-chrome-stable',
    'google-chrome',
    'microsoft-edge',
    'chromium',
    'chromium-browser',
  ].flatMap((name) => ['/usr/bin', '/usr/local/bin', '/snap/bin'].map((dir) => join(dir, name)));
}
export const findBrowser = () => browserPaths().find((path) => existsSync(path));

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

interface Place {
  x: number;
  y: number;
  shown: boolean;
  covered: string;
  role: string;
  name: string;
  hint: string;
  submits: boolean;
  fields: number;
  method: string;
}
interface Tab {
  target: string;
  session: string;
  title: string;
  url: string;
}
export interface BrowserOptions {
  profile: string;
  executable?: string;
  headless?: boolean;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const text = (value: unknown) => (typeof value === 'string' ? value : '');

export function webAddress(value: string): string {
  const typed = value.trim();
  const url = URL.parse(
    /^[a-z][a-z0-9+.-]*:/i.test(typed) && !/^[\w.-]+:\d/.test(typed) ? typed : 'https://' + typed,
  );
  if (!url || !['http:', 'https:'].includes(url.protocol))
    throw new ToolError('Only http and https addresses can be opened.');
  if (url.username || url.password)
    throw new ToolError('Addresses with a password are not opened.');
  return url.href;
}

export class Browser {
  #options: BrowserOptions;
  #child?: ChildProcess;
  #cdp?: Cdp;
  #starting?: Promise<Cdp>;
  #tabs: Tab[] = [];
  #active = '';
  #notes: string[] = [];

  constructor(options: BrowserOptions) {
    this.#options = options;
  }

  async #start(): Promise<Cdp> {
    const executable = this.#options.executable ?? findBrowser();
    if (!executable)
      throw new ToolError('No supported browser was found. Install Chrome, Edge or Brave.');
    const { profile } = this.#options;
    await mkdir(profile, { recursive: true, mode: 0o700 });
    const portFile = join(profile, 'DevToolsActivePort');
    const address = async () => {
      const [port, path] = (await readFile(portFile, 'utf8').catch(() => '')).split('\n');
      return port && path ? `ws://127.0.0.1:${port}${path.trim()}` : undefined;
    };
    // A browser left open by an earlier run still owns the profile, so it is used again.
    const earlier = await address();
    const open = earlier && (await Cdp.connect(earlier).catch(() => undefined));
    if (open) return this.#attach(open);
    await rm(portFile, { force: true });
    const child = spawn(
      executable,
      [
        '--remote-debugging-port=0',
        '--user-data-dir=' + profile,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-sync',
        '--password-store=basic',
        '--use-mock-keychain',
        '--window-size=1280,900',
        ...(this.#options.headless ? ['--headless=new'] : []),
        'about:blank',
      ],
      { stdio: 'ignore' },
    );
    this.#child = child;
    let failed = '';
    child.once('error', () => (failed = 'The browser could not start.'));
    child.once('exit', () => (failed ||= 'The browser closed before it was ready.'));
    for (let tries = 0; tries < 300; tries++) {
      const ready = await address();
      // On a slow computer the address is written before the browser answers on it.
      const cdp = ready && (await Cdp.connect(ready).catch(() => undefined));
      if (cdp) return this.#attach(cdp);
      if (failed) throw new ToolError(failed);
      await pause(50);
    }
    child.kill();
    throw new ToolError('The browser took too long to start.');
  }

  async #attach(cdp: Cdp): Promise<Cdp> {
    cdp.on('Target.attachedToTarget', (params) => {
      const info = params.targetInfo;
      if (!isObject(info) || info.type !== 'page') return;
      const session = text(params.sessionId);
      this.#tabs.push({ target: text(info.targetId), session, title: '', url: text(info.url) });
      this.#active = session;
      void cdp.send('Page.enable', {}, session).catch(() => {});
    });
    cdp.on('Target.detachedFromTarget', (params) => {
      this.#tabs = this.#tabs.filter((tab) => tab.session !== params.sessionId);
      if (this.#active === params.sessionId) this.#active = this.#tabs.at(-1)?.session ?? '';
    });
    cdp.on('Target.targetInfoChanged', (params) => {
      const info = isObject(params.targetInfo) ? params.targetInfo : {};
      const tab = this.#tabs.find((entry) => entry.target === info.targetId);
      if (tab) Object.assign(tab, { title: text(info.title), url: text(info.url) });
    });
    cdp.on('Page.javascriptDialogOpening', (params, session) => {
      const harmless = params.type === 'alert' || params.type === 'beforeunload';
      this.#notes.push(
        `The page showed a ${text(params.type)}: "${text(params.message).slice(0, 300)}". It was ${harmless ? 'closed' : 'declined'}.`,
      );
      void cdp.send('Page.handleJavaScriptDialog', { accept: harmless }, session).catch(() => {});
    });
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
    await cdp.send('Target.setDiscoverTargets', { discover: true });
    await cdp.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    });
    for (let tries = 0; tries < 60 && !this.#active; tries++) await pause(25);
    this.#cdp = cdp;
    return cdp;
  }

  async #ready(): Promise<Cdp> {
    if (this.#cdp && !this.#cdp.closed) {
      if (!this.#active) {
        await this.#cdp.send('Target.createTarget', { url: 'about:blank' });
        for (let tries = 0; tries < 60 && !this.#active; tries++) await pause(25);
      }
      return this.#cdp;
    }
    this.#tabs = [];
    this.#active = '';
    this.#starting ??= this.#start().finally(() => (this.#starting = undefined));
    return this.#starting;
  }

  /** Calls the page reader. A navigation in between replaces the page, so it tries once more. */
  async #page(expression: string): Promise<unknown> {
    const cdp = await this.#ready();
    const session = this.#active;
    for (let attempt = 0; ; attempt++) {
      try {
        const { frameTree } = await cdp.send('Page.getFrameTree', {}, session);
        const frame = isObject(frameTree) && isObject(frameTree.frame) ? frameTree.frame.id : '';
        const { executionContextId } = await cdp.send(
          'Page.createIsolatedWorld',
          { frameId: frame, worldName: 'maxelle' },
          session,
        );
        const reply = await cdp.send(
          'Runtime.evaluate',
          {
            expression: `(${pageAgent.toString()})();${expression}`,
            contextId: executionContextId,
            awaitPromise: true,
            returnByValue: true,
          },
          session,
        );
        if (isObject(reply.exceptionDetails)) {
          const { exception } = reply.exceptionDetails;
          const message = isObject(exception) ? text(exception.description).split('\n')[0] : '';
          throw new ToolError(message.replace(/^Error: /, '') || 'The page could not be read.');
        }
        return isObject(reply.result) ? reply.result.value : undefined;
      } catch (error) {
        if (error instanceof ToolError || attempt >= 4 || cdp.closed) throw error;
        await pause(120);
      }
    }
  }

  async #settle(calm = 120, limit = 2500): Promise<void> {
    await pause(30);
    await this.#page(`__maxelle.quiet(${calm}, ${limit})`).catch(() => {});
  }

  async look(): Promise<string> {
    const page = await this.#page('__maxelle.look()');
    if (!isObject(page)) return 'The page is empty.';
    const lines = Array.isArray(page.lines) ? page.lines.map(String) : [];
    const notes = this.#notes.splice(0);
    const others = this.#tabs.length > 1;
    return [
      ...notes,
      ...(others
        ? [
            'Tabs: ' +
              this.#tabs
                .map(
                  (tab, i) =>
                    `${i + 1}${tab.session === this.#active ? ' (current)' : ''} ${tab.title || tab.url}`,
                )
                .join(', '),
          ]
        : []),
      `Page: ${text(page.title)} (${text(page.url)})`,
      `Screen ${Number(page.screen).toFixed(1)} of ${Number(page.screens).toFixed(1)}`,
      ...lines,
      ...(page.cut ? ['(More here. Scroll to see the rest.)'] : []),
    ].join('\n');
  }

  async screenshot(): Promise<string> {
    const cdp = await this.#ready();
    const { data } = await cdp.send(
      'Page.captureScreenshot',
      { format: 'jpeg', quality: 60, optimizeForSpeed: true },
      this.#active,
    );
    return text(data);
  }
  text = async () => text(await this.#page('__maxelle.text()'));

  async #placeOf(ref: number): Promise<Place> {
    const place = await this.#page(`__maxelle.place(${ref})`);
    if (!isObject(place)) throw new ToolError(`Element ${ref} is not on the page.`);
    return place as unknown as Place;
  }

  async #press(name: string): Promise<void> {
    const cdp = await this.#ready();
    const parts = name
      .toLowerCase()
      .split('+')
      .map((part) => part.trim());
    const main = parts.pop() ?? '';
    const bits: Record<string, number> = { alt: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, shift: 8 };
    const modifiers = parts.reduce((sum, part) => sum | (bits[part] ?? 0), 0);
    const known = keys[main];
    if (!known && main.length !== 1) throw new ToolError(`Unknown key "${name}".`);
    const [key, code] = known ?? [main, main.toUpperCase().charCodeAt(0)];
    const typed = main === 'enter' ? '\r' : key.length === 1 && !(modifiers & 7) ? key : undefined;
    const base = { key, code: known ? key : undefined, windowsVirtualKeyCode: code, modifiers };
    await cdp.send(
      'Input.dispatchKeyEvent',
      { type: 'keyDown', ...base, ...(typed ? { text: typed } : {}) },
      this.#active,
    );
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, this.#active);
  }

  async #click(place: Place): Promise<void> {
    const cdp = await this.#ready();
    const at = { x: place.x, y: place.y, button: 'left', clickCount: 1 };
    await cdp.send(
      'Input.dispatchMouseEvent',
      { type: 'mouseMoved', x: at.x, y: at.y },
      this.#active,
    );
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at }, this.#active);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at }, this.#active);
  }

  async #permit(context: ControlContext, place: Place, enter = false): Promise<void> {
    const sends = (place.submits || enter) && place.method === 'post' && place.fields > 1;
    if (!sends && !(looksLasting(place.name) && !(enter && place.role === 'textbox'))) return;
    const host = URL.parse(this.#tabs.find((tab) => tab.session === this.#active)?.url ?? '')?.host;
    const allowed = await context.ask({
      kind: 'approve',
      text: `${enter ? 'Send this form' : `Click "${place.name || 'this button'}"`}${host ? ' on ' + host : ''}?`,
    });
    if (!allowed)
      throw new ToolError('The person said no to this step. Do not try it another way.');
  }

  async act(action: JsonObject, context: ControlContext): Promise<void> {
    const cdp = await this.#ready();
    const ref = Number(action.ref ?? 0);
    switch (action.do) {
      case 'open': {
        const url = webAddress(text(action.url));
        context.step('Opening ' + new URL(url).host);
        const { errorText } = await cdp.send('Page.navigate', { url }, this.#active);
        if (errorText) throw new ToolError(`The page did not open: ${text(errorText)}.`);
        await this.#settle(200, 6000);
        return;
      }
      case 'click': {
        const place = await this.#placeOf(ref);
        if (!place.shown) throw new ToolError(`Element ${ref} is hidden.`);
        if (place.covered) throw new ToolError(`Element ${ref} is covered by "${place.covered}".`);
        if (place.role === 'file') throw new ToolError('Files are not uploaded.');
        await this.#permit(context, place);
        context.step(`Clicking "${place.name || place.role}"`);
        // Asking can take a while and the page may have moved.
        await this.#click(await this.#placeOf(ref));
        await this.#settle();
        return;
      }
      case 'type': {
        const place = await this.#placeOf(ref);
        if (isSecretField(place.role, place.name, place.hint))
          throw new ToolError('Only the person fills in this field. Use hand_over.');
        context.step(`Typing into "${place.name || 'the field'}"`);
        await this.#click(place);
        await this.#page(`__maxelle.clear(${ref})`);
        const value = text(action.text);
        if (value) await cdp.send('Input.insertText', { text: value }, this.#active);
        else await this.#press('delete');
        if (action.enter) {
          await this.#permit(context, place, true);
          await this.#press('enter');
        }
        await this.#settle();
        return;
      }
      case 'select':
        context.step('Choosing ' + text(action.option));
        await this.#page(`__maxelle.choose(${ref}, ${JSON.stringify(text(action.option))})`);
        await this.#settle();
        return;
      case 'key':
        if (/enter|space/i.test(text(action.key))) {
          const place = await this.#page('__maxelle.place(0)').catch(() => undefined);
          if (isObject(place))
            await this.#permit(context, place as unknown as Place, /enter/i.test(text(action.key)));
        }
        await this.#press(text(action.key));
        await this.#settle();
        return;
      case 'scroll':
        await this.#page(`__maxelle.scroll(${ref}, ${Number(action.screens ?? 1) || 1})`);
        await this.#settle(80, 900);
        return;
      case 'back':
        await this.#page('void history.back()');
        await this.#settle(200, 5000);
        return;
      case 'wait':
        await pause(Math.min(10, Math.max(0, Number(action.seconds ?? 1))) * 1000);
        return;
      case 'tab': {
        const tab = this.#tabs[Number(action.index) - 1];
        if (!tab) throw new ToolError('There is no such tab.');
        this.#active = tab.session;
        await cdp.send('Target.activateTarget', { targetId: tab.target });
        return;
      }
      default:
        throw new ToolError('Unknown action.');
    }
  }

  async show(): Promise<void> {
    const cdp = await this.#ready();
    await cdp.send('Page.bringToFront', {}, this.#active);
  }

  async close(): Promise<void> {
    const cdp = this.#cdp;
    this.#cdp = undefined;
    // A clean exit keeps sign-ins the person made in this profile.
    if (cdp && !cdp.closed) await cdp.send('Browser.close').catch(() => {});
    const child = this.#child;
    this.#child = undefined;
    if (!child || child.exitCode !== null) return;
    const gone = new Promise((resolve) => child.once('exit', resolve));
    await Promise.race([gone, pause(3000).then(() => child.kill())]);
  }
}

const maxActions = 12;
export function browserTools(browser: Browser): ControlTool[] {
  return [
    {
      name: 'browser',
      description:
        'Acts in the web browser and returns what the page shows now, with a number for every control. ' +
        'Send several actions at once whenever the next ones do not depend on seeing the result: it is much faster. ' +
        'Send an empty list just to look.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['actions'],
        properties: {
          actions: {
            type: 'array',
            maxItems: maxActions,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['do'],
              properties: {
                do: {
                  type: 'string',
                  enum: ['open', 'click', 'type', 'select', 'key', 'scroll', 'back', 'wait', 'tab'],
                },
                url: { type: 'string', description: 'For open.' },
                ref: {
                  type: 'integer',
                  description:
                    'Number of the control. For click, type, select, and scroll inside a list.',
                },
                text: { type: 'string', description: 'For type. Replaces what is there.' },
                enter: { type: 'boolean', description: 'For type: press Enter afterwards.' },
                option: { type: 'string', description: 'For select: the visible option.' },
                key: { type: 'string', description: 'For key, such as Escape or ctrl+a.' },
                screens: { type: 'number', description: 'For scroll. Negative goes up.' },
                seconds: { type: 'number', description: 'For wait.' },
                index: { type: 'integer', description: 'For tab.' },
              },
            },
          },
        },
      },
      async run(args, context): Promise<ToolOutput> {
        const actions = Array.isArray(args.actions) ? args.actions.slice(0, maxActions) : [];
        let done = 0;
        let problem = '';
        for (const action of actions) {
          context.signal.throwIfAborted();
          if (!isObject(action)) throw new ToolError('Every action is an object.');
          try {
            await browser.act(action, context);
            done++;
          } catch (error) {
            if (context.signal.aborted) throw error;
            problem = `Action ${done + 1} (${text(action.do)}) failed: ${error instanceof Error ? error.message : 'unknown error'} ${done} of ${actions.length} actions were done.\n`;
            break;
          }
        }
        return { text: problem + (await browser.look()) };
      },
    },
    {
      name: 'browser_text',
      description: 'Returns all readable text of the current page, for articles and long lists.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async run(_args, context) {
        context.step('Reading the page');
        return { text: await browser.text() };
      },
    },
    {
      name: 'browser_screenshot',
      description:
        'A picture of the page. Slow. Only for things text cannot tell, such as charts, maps or photos.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async run(_args, context) {
        context.step('Looking at the page');
        return { text: 'The page as a picture:', image: await browser.screenshot() };
      },
    },
  ];
}
