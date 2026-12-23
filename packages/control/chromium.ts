import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isObject } from '../integrations/contracts.js';
import { Cdp } from './cdp.js';
import { ToolError } from './contracts.js';
import { devToolsPage, patiently, pause, text, type PageView } from './page.js';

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

interface Target {
  target: string;
  session: string;
  title: string;
  url: string;
}
export interface ChromiumOptions {
  profile?: string;
  /** For a browser that runs elsewhere. It is neither started nor closed from here. */
  connect?: () => Promise<Cdp>;
  executable?: string;
  headless?: boolean;
}

/** A Chromium browser in its own window, where the app cannot draw web pages itself. */
export class Chromium implements PageView {
  #page = devToolsPage(async (method, params = {}) =>
    (await this.#ready()).send(method, params, this.#active),
  );
  #options: ChromiumOptions;
  #child?: ChildProcess;
  #cdp?: Cdp;
  #starting?: Promise<Cdp>;
  #tabs: Target[] = [];
  #active = '';
  #notes: string[] = [];

  constructor(options: ChromiumOptions) {
    this.#options = options;
  }

  async #start(): Promise<Cdp> {
    if (this.#options.connect) return this.#attach(await this.#options.connect());
    const executable = this.#options.executable ?? findBrowser();
    if (!executable)
      throw new ToolError('No supported browser was found. Install Chrome, Edge or Brave.');
    const profile = this.#options.profile;
    if (!profile) throw new ToolError('The browser has no profile.');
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
        await this.#newTab(this.#cdp);
      }
      return this.#cdp;
    }
    this.#tabs = [];
    this.#active = '';
    this.#starting ??= this.#start().finally(() => (this.#starting = undefined));
    return this.#starting;
  }

  evaluate = (expression: string) =>
    patiently(
      () => this.#page.evaluate(expression),
      () => !!this.#cdp?.closed,
    );
  async open(url: string, fresh = false): Promise<void> {
    const cdp = await this.#ready();
    if (fresh && this.#tabs.length) await this.#newTab(cdp);
    const { errorText } = await cdp.send('Page.navigate', { url }, this.#active);
    if (errorText) throw new ToolError(`The page did not open: ${text(errorText)}.`);
  }
  click = (x: number, y: number) => this.#page.click(x, y);
  insert = (value: string) => this.#page.insert(value);
  press = (name: string) => this.#page.press(name);
  screenshot = () => this.#page.screenshot();
  notes = () => this.#notes.splice(0);
  tabs = async () =>
    this.#tabs.map((tab) => ({
      title: tab.title || tab.url,
      current: tab.session === this.#active,
    }));
  async #newTab(cdp: Cdp): Promise<void> {
    const before = this.#active;
    await cdp.send('Target.createTarget', { url: 'about:blank' });
    for (let tries = 0; tries < 60 && this.#active === before; tries++) await pause(25);
  }
  async closeTab(index: number): Promise<void> {
    const cdp = await this.#ready();
    const tab = this.#tabs[index];
    if (!tab) throw new ToolError('There is no such tab.');
    await cdp.send('Target.closeTarget', { targetId: tab.target });
    for (let tries = 0; tries < 60 && this.#tabs.includes(tab); tries++) await pause(25);
  }
  async choose(index: number): Promise<void> {
    const cdp = await this.#ready();
    const tab = this.#tabs[index];
    if (!tab) throw new ToolError('There is no such tab.');
    this.#active = tab.session;
    await cdp.send('Target.activateTarget', { targetId: tab.target });
  }

  async close(): Promise<void> {
    const cdp = this.#cdp;
    this.#cdp = undefined;
    if (this.#options.connect) return void cdp?.close();
    // A clean exit keeps sign-ins the person made in this profile.
    if (cdp && !cdp.closed) await cdp.send('Browser.close').catch(() => {});
    const child = this.#child;
    this.#child = undefined;
    if (!child || child.exitCode !== null) return;
    const gone = new Promise((resolve) => child.once('exit', resolve));
    await Promise.race([gone, pause(3000).then(() => child.kill())]);
  }
}
