import { chmod, readdir } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { WebSocketServer, type RawData, type WebSocket as Peer } from 'ws';
import { Cdp } from '../control/cdp.js';
import { pageAgent } from '../control/page-script.js';
import { isObject, type JsonObject } from '../integrations/contracts.js';
import { allowedEvents, checkCommand, Private } from './filter.js';
import { createPhoneInput, type Target } from './phone-input.js';
import { createPhones } from './phones.js';
import {
  packFrame,
  subprotocol,
  type ComputerMessage,
  type Input,
  type Refusal,
  type Role,
  type ViewerMessage,
} from './protocol.js';
import { size, type Screen } from './screen.js';
import { verifyToken } from './token.js';

const widest = size.width;
/** Frames on their way to one viewer at most. */
const inFlight = 3;
/** Frames in a second. Data out of the sandbox costs, so only taking over is smooth. */
const rateOf = (width: number, held: boolean) => (held ? 20 : width <= 640 ? 3 : 5);
/** What the helper of the desktop does for an agent. */
const operations: Record<string, readonly string[]> = {
  look: [],
  apps: [],
  open: ['name'],
  press: ['ref', 'double'],
  point: ['x', 'y', 'double'],
  type: ['ref', 'text', 'add'],
  key: ['key'],
  scroll: ['ref', 'screens'],
  resume: [],
  screenshot: [],
};
const world = 'maxelle-private';
/** A page that does not say in this time cannot be checked. */
const lookMs = 2000;
async function share(folder: string): Promise<void> {
  for (const name of await readdir(folder).catch(() => []))
    await chmod(join(folder, name), 0o664).catch(() => {});
}
const editable = `(el) => el.matches?.('textarea,input:not([type=checkbox],[type=radio],[type=button],[type=submit])') || el.isContentEditable`;
/**
 * Marks the field the person typed in and reads it, so it can be kept from the agent. Starts with
 * a sign when the keys go to this page and not to the address field or to another app.
 */
const markField = `(() => {
  if (!document.hasFocus()) return '';
  let el = document.activeElement;
  for (;;) {
    const inner = el?.shadowRoot?.activeElement ?? (el?.tagName === 'IFRAME' ? el.contentDocument?.activeElement : null);
    if (!inner) break;
    el = inner;
  }
  if (!el || !(${editable})(el)) return '+';
  el.setAttribute('data-maxelle-private', '');
  return '+' + String(el.value ?? el.innerText ?? '');
})()`;
/** Dots instead of letters from now on, so a screenshot shows nothing either. */
const maskFields = `(() => {
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.hasAttribute('data-maxelle-private')) el.style.setProperty('-webkit-text-security', 'disc', 'important');
      if (el.shadowRoot) walk(el.shadowRoot);
      if (el.tagName === 'IFRAME' && el.contentDocument) walk(el.contentDocument);
    }
  };
  walk(document);
})()`;

interface Viewer {
  socket: Peer;
  /** The key a phone proved itself with. None for a computer of the person. */
  phone?: string;
  guard?: ReturnType<typeof createPhoneInput>;
  width: number;
  watching: boolean;
  /** The number of the last frame sent. */
  sent: number;
  /** When each frame still on its way left. */
  flying: Map<number, number>;
}
interface Agent {
  socket: Peer;
  /** What waits until the person gives control back. */
  waiting: JsonObject[];
  shots: Set<number>;
}
export interface ComputerOptions {
  /** The key of this session. */
  secret: string;
  screen: Screen;
  /** Starts the browser when it is closed and gives its DevTools address. */
  browser(url?: string): Promise<string>;
  /** Where files go that the person downloads. Agents download nothing. */
  downloads: string;
  /** Where what phones are checked against is kept. */
  phonesFile?: string;
}

export function createComputer({
  secret,
  screen,
  browser,
  downloads,
  phonesFile,
}: ComputerOptions): {
  server: Server;
  openBrowser(url: string): Promise<void>;
  close(): void;
} {
  const hidden = new Private();
  const phones = createPhones(phonesFile);
  const viewers = new Set<Viewer>();
  const agents = new Set<Agent>();
  const pages = new Map<string, string>();
  let holder: Viewer | undefined;
  let typed = '';
  let quality = 50;
  let latency = 0;
  let tuned = 0;
  let filming = '';
  let cut = () => {};
  let frame: { n: number; bytes: Uint8Array } | undefined;
  let count = 0;
  let cdp: Cdp | undefined;
  let joining: Promise<Cdp> | undefined;

  const run = (method: string, params: JsonObject = {}, session?: string) =>
    cdp?.send(method, params, session).catch(() => ({}) as JsonObject) ??
    Promise.resolve({} as JsonObject);

  const room = (viewer: Viewer) => viewer.watching && viewer.flying.size < inFlight;
  function deliver(viewer: Viewer): void {
    if (!frame || !room(viewer) || viewer.sent >= frame.n) return;
    viewer.sent = frame.n;
    viewer.flying.set(frame.n, Date.now());
    viewer.socket.send(frame.bytes);
  }
  /** Starts, changes or ends the film of the screen to fit who is watching. */
  function cast(): void {
    const watching = [...viewers].filter((viewer) => viewer.watching);
    const width = Math.min(widest, Math.max(0, ...watching.map((viewer) => viewer.width)));
    const picture = { width, quality, rate: rateOf(width, !!holder), pointer: !holder };
    const wanted = width ? JSON.stringify(picture) : '';
    if (wanted === filming) return watching.forEach(deliver);
    cut();
    filming = wanted;
    cut = wanted
      ? screen.film(picture, (jpeg) => {
          frame = { n: ++count, bytes: packFrame({ n: count, ...size, jpeg }) };
          viewers.forEach(deliver);
        })
      : () => {};
  }

  /** The person may download and pick files. An agent may not, so it changes with who is in control. */
  async function rules(): Promise<void> {
    await run(
      'Browser.setDownloadBehavior',
      holder
        ? { behavior: 'allow', downloadPath: downloads, eventsEnabled: true }
        : { behavior: 'deny' },
    );
    await Promise.all([...pages.values()].map(choosers));
  }
  const choosers = (session: string) =>
    run('Page.setInterceptFileChooserDialog', { enabled: !holder }, session);

  /** Watches over the browser, which the person may close and open like any other app. */
  async function attach(address: string): Promise<Cdp> {
    const joined = await Cdp.connect(address);
    cdp = joined;
    joined.on('Target.attachedToTarget', (params) => {
      const info = isObject(params.targetInfo) ? params.targetInfo : {};
      if (info.type !== 'page') return;
      const session = String(params.sessionId);
      pages.set(String(info.targetId), session);
      void run('Page.enable', {}, session);
      void choosers(session);
    });
    joined.on('Target.detachedFromTarget', (params) => {
      for (const [target, session] of pages) if (session === params.sessionId) pages.delete(target);
    });
    // The browser keeps its files to itself, and the apps run as somebody else.
    joined.on('Browser.downloadProgress', ({ state }) => {
      if (state === 'completed') void share(downloads);
    });
    // With an agent at work it answers dialogs itself, and the person sees them on the screen.
    joined.on('Page.javascriptDialogOpening', (params, session) => {
      if (agents.size || holder) return;
      const accept = params.type === 'alert' || params.type === 'beforeunload';
      void run('Page.handleJavaScriptDialog', { accept }, session);
    });
    await rules();
    await joined.send('Target.setDiscoverTargets', { discover: true });
    await joined.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    });
    return joined;
  }
  /** `fresh`: it was closed, so it opens with this address. */
  async function withBrowser(url?: string): Promise<{ address: string; fresh: boolean }> {
    const fresh = !cdp || cdp.closed;
    if (fresh) pages.clear();
    const address = await browser(url);
    if (!cdp || cdp.closed)
      await (joining ??= attach(address).finally(() => {
        joining = undefined;
      }));
    return { address, fresh };
  }
  async function openBrowser(url: string): Promise<void> {
    const { fresh } = await withBrowser(url);
    if (fresh) return;
    const last = [...pages.keys()].at(-1);
    if (url === 'about:blank' && last) await run('Target.activateTarget', { targetId: last });
    else await run('Target.createTarget', { url });
  }

  /** Runs in a world of its own, in every page or in the one that has the keyboard. */
  async function inPages(expression: string): Promise<(string | undefined)[]> {
    return Promise.all(
      [...pages.values()].map(async (session) => {
        const { frameTree } = await run('Page.getFrameTree', {}, session);
        const main = isObject(frameTree) && isObject(frameTree.frame) ? frameTree.frame.id : '';
        const { executionContextId } = await run(
          'Page.createIsolatedWorld',
          { frameId: main, worldName: world },
          session,
        );
        const { result } = await run(
          'Runtime.evaluate',
          { expression, contextId: executionContextId, returnByValue: true },
          session,
        );
        return isObject(result) && typeof result.value === 'string' ? result.value : undefined;
      }),
    );
  }
  /** What a tap at this point, or a key, reaches in the pages that are visible. */
  async function lookAt(at?: { x: number; y: number }): Promise<Target[]> {
    const asked = at
      ? `__maxelle.under(${Number(at.x) * size.width}, ${Number(at.y) * size.height})`
      : '__maxelle.focused()';
    const expression = `(${pageAgent.toString()})(); JSON.stringify(${asked})`;
    let late: NodeJS.Timeout | undefined;
    const unknown = new Promise<(string | undefined)[]>((resolve) => {
      late = setTimeout(() => resolve([undefined]), lookMs);
    });
    const values = await Promise.race([inPages(expression), unknown]);
    clearTimeout(late);
    return values.flatMap((value) => {
      if (value === undefined) return [{ blind: true as const, url: '' }];
      const target = JSON.parse(value) as Target | null;
      return target ? [target] : [];
    });
  }
  /** What goes into a web page stays private. A page that does not answer counts as one. */
  async function markTyped(text = ''): Promise<void> {
    for (const value of await inPages(markField)) {
      if (value === '') continue;
      hidden.add(text);
      hidden.add(value?.slice(1) ?? '');
    }
  }

  async function act(input: Input): Promise<void> {
    if (input.kind === 'key' && input.down) {
      const { key, text } = input;
      if (text && text !== '\r') typed += text;
      else if (key.length > 1 && key !== 'Shift') typed = '';
    } else if (input.kind === 'down') typed = '';
    await screen.input(input);
    if (input.kind === 'text' || (input.kind === 'key' && input.down))
      await markTyped(input.kind === 'text' ? input.text : typed);
  }

  const say = (socket: Peer, message: ComputerMessage) => socket.send(JSON.stringify(message));
  function tell(): void {
    const watched = [...viewers].filter((viewer) => viewer.phone).length;
    for (const viewer of viewers) {
      say(viewer.socket, { t: 'control', held: !!holder, mine: holder === viewer });
      if (!viewer.phone) say(viewer.socket, { t: 'watched', phones: watched });
    }
  }
  function turnAway(socket: Peer, why: Refusal): void {
    say(socket, { t: 'refused', why });
    socket.close();
  }
  /** It leaves at once, not only when its side of the connection closes. */
  function drop(viewer: Viewer, why: Refusal): void {
    viewers.delete(viewer);
    turnAway(viewer.socket, why);
    void next(() => (holder === viewer ? give() : undefined));
    cast();
    tell();
  }
  /** Shows nothing until the phone proves that a computer of the person allows it. */
  function greet(socket: Peer): void {
    const silent = setTimeout(() => socket.terminate(), 10_000);
    socket.on('close', () => clearTimeout(silent));
    // A phone asks for pictures right behind its hello, before that is checked.
    const early: RawData[] = [];
    const wait = (data: RawData) => void (early.length < 20 && early.push(data));
    socket.once('message', (data) => {
      socket.on('message', wait);
      clearTimeout(silent);
      let message: unknown;
      try {
        message = JSON.parse(String(data));
      } catch {
        message = undefined;
      }
      if (!isObject(message) || message.t !== 'hello') return socket.close();
      phones
        .admit(message.requests)
        .then((found) => {
          if (socket.readyState !== socket.OPEN) return;
          if ('why' in found) turnAway(socket, found.why);
          // The permission may have been taken away while the request was checked.
          else if (!phones.allowed(found.key)) turnAway(socket, 'not-allowed');
          else {
            socket.off('message', wait);
            watch(socket, found.key);
            for (const data of early) socket.emit('message', data);
          }
        })
        .catch(() => socket.close());
    });
  }
  const send = (agent: Agent, message: JsonObject) => {
    const id = Number(message.id);
    const shot = agent.shots.delete(id) && isObject(message.result);
    const { params, result, error } = message;
    agent.socket.send(
      JSON.stringify(
        shot
          ? message
          : {
              ...message,
              ...(params ? { params: hidden.hide(params) } : {}),
              ...(result ? { result: hidden.hide(result) } : {}),
              ...(error ? { error: hidden.hide(error) } : {}),
            },
      ),
    );
  };
  async function give(): Promise<void> {
    // The last letters may still be on their way to the page.
    await new Promise((resolve) => setTimeout(resolve, 80));
    await markTyped();
    await inPages(maskFields);
    holder = undefined;
    typed = '';
    await rules();
    cast();
    for (const agent of agents) for (const message of agent.waiting.splice(0)) send(agent, message);
    tell();
  }

  /** One thing at a time, so letters arrive in order and control changes between them. */
  let queue: Promise<unknown> = Promise.resolve();
  const next = (work: () => unknown) => (queue = queue.then(work).catch(() => {}));
  /** The last move that still waits. A newer one takes its place, so the pointer never lags behind. */
  let moving: { viewer: Viewer; input: Input } | undefined;
  function enter(viewer: Viewer, input: Input): void {
    if (input.kind === 'move' && moving?.viewer === viewer) {
      moving.input = input;
      return;
    }
    const entry = { viewer, input };
    moving = input.kind === 'move' ? entry : undefined;
    void next(() => {
      if (moving === entry) moving = undefined;
      if (holder !== viewer) return undefined;
      return viewer.guard ? viewer.guard.input(entry.input) : act(entry.input);
    });
  }

  function watch(socket: Peer, phone?: string): void {
    const viewer: Viewer = {
      socket,
      ...(phone ? { phone } : {}),
      width: widest,
      watching: false,
      sent: 0,
      flying: new Map(),
    };
    if (phone)
      viewer.guard = createPhoneInput({
        look: lookAt,
        act,
        say: (message) => say(socket, message),
      });
    viewers.add(viewer);
    socket.on('message', (data) => {
      let message: ViewerMessage;
      try {
        message = JSON.parse(String(data)) as ViewerMessage;
      } catch {
        return;
      }
      if (!viewers.has(viewer)) return;
      if (message.t === 'ack') {
        const left = viewer.flying.get(message.n);
        if (left === undefined) return;
        viewer.flying.delete(message.n);
        latency = latency * 0.7 + (Date.now() - left) * 0.3;
        // A slow line gets rougher pictures, a fast one sharper ones.
        const worse = latency > 500 && quality > 30;
        const better = latency < 200 && quality < 65;
        if (Date.now() - tuned > 5000 && (worse || better)) {
          quality += worse ? -10 : 5;
          tuned = Date.now();
          cast();
        } else deliver(viewer);
      } else if (message.t === 'watch') {
        viewer.width = Math.round(Math.min(widest, Math.max(320, Number(message.width) || widest)));
        if (!viewer.watching) {
          Object.assign(viewer, { watching: true, sent: 0 });
          viewer.flying.clear();
        }
        cast();
        // What is sent right after the connection opens can get lost on the way.
        tell();
      } else if (message.t === 'unwatch') {
        viewer.watching = false;
        cast();
        tell();
      } else if (message.t === 'take') {
        void next(async () => {
          if (!viewers.has(viewer)) return;
          holder = message.first === true && !phone ? viewer : (holder ?? viewer);
          await rules();
          cast();
          tell();
        });
      } else if (message.t === 'give') {
        void next(() => (holder === viewer ? give() : undefined));
      } else if (message.t === 'input' && isObject(message.input)) {
        enter(viewer, message.input);
      } else if (message.t === 'answer') {
        const { id, yes } = message;
        void next(() => (holder === viewer ? viewer.guard?.answer(id, yes === true) : undefined));
      } else if (message.t === 'phones' && !phone) {
        phones.set(message.computer, message.keys);
        for (const other of viewers)
          if (other.phone && !phones.allowed(other.phone)) drop(other, 'not-allowed');
        tell();
      } else if (message.t === 'stop-phones' && !phone) {
        for (const other of viewers)
          if (other.phone) {
            phones.stop(other.phone);
            drop(other, 'stopped');
          }
      }
    });
    socket.on('close', () => {
      viewers.delete(viewer);
      void next(() => (holder === viewer ? give() : undefined));
      cast();
      tell();
    });
    tell();
  }

  function relay(socket: Peer): void {
    const agent: Agent = { socket, waiting: [], shots: new Set() };
    agents.add(agent);
    let upstream: WebSocket | undefined;
    const early: string[] = [];
    withBrowser()
      .then(({ address }) => {
        if (socket.readyState !== socket.OPEN) return;
        const opened = (upstream = new WebSocket(address));
        opened.addEventListener('open', () => {
          early.splice(0).forEach((line) => opened.send(line));
        });
        opened.addEventListener('message', (event) => {
          const message = JSON.parse(String(event.data)) as JsonObject;
          if (typeof message.method === 'string' && !allowedEvents.has(message.method)) return;
          if (holder) agent.waiting.push(message);
          else send(agent, message);
        });
        opened.addEventListener('close', () => socket.close());
      })
      .catch(() => socket.close());
    socket.on('message', (data) => {
      let command: unknown;
      try {
        command = JSON.parse(String(data));
      } catch {
        command = undefined;
      }
      if (!isObject(command) || typeof command.id !== 'number') return socket.close();
      const { id, method, sessionId } = command;
      const checked = holder
        ? { refused: 'The person is in control.' }
        : checkCommand(String(method), command.params);
      if ('refused' in checked) {
        socket.send(JSON.stringify({ id, sessionId, error: { message: checked.refused } }));
        return;
      }
      if (method === 'Page.captureScreenshot') agent.shots.add(id);
      const line = JSON.stringify({
        id,
        method,
        params: checked.params,
        ...(typeof sessionId === 'string' ? { sessionId } : {}),
      });
      if (upstream?.readyState === WebSocket.OPEN) upstream.send(line);
      else early.push(line);
    });
    socket.on('close', () => {
      agents.delete(agent);
      upstream?.close();
    });
  }

  /** The apps of the desktop for an agent, one request at a time. */
  function operate(socket: Peer): void {
    let turn: Promise<unknown> = Promise.resolve();
    socket.on('message', (data) => {
      let request: unknown;
      try {
        request = JSON.parse(String(data));
      } catch {
        request = undefined;
      }
      if (!isObject(request) || typeof request.id !== 'number') return socket.close();
      const { id, op, ...given } = request;
      const names = Object.hasOwn(operations, String(op)) ? operations[String(op)]! : undefined;
      const answer = (value: JsonObject) => socket.send(JSON.stringify({ id, ...value }));
      if (!names) return answer({ error: 'This is not allowed here.' });
      const args = Object.fromEntries(Object.entries(given).filter(([key]) => names.includes(key)));
      turn = turn.then(async () => {
        if (holder) return answer({ error: 'The person is in control.' });
        try {
          const ok = await screen.ask(String(op), args);
          // What was on the screen in the meantime belongs to the person.
          if (holder) answer({ error: 'The person is in control.' });
          else answer({ ok: op === 'screenshot' ? ok : hidden.hide(ok) });
        } catch (error) {
          answer({ error: hidden.hide(error instanceof Error ? error.message : 'It failed.') });
        }
      });
    });
  }

  const server = createServer((request, response) => {
    response.writeHead(request.url === '/health' ? 200 : 404).end();
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 5000;
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 256 * 1024,
    handleProtocols: () => subprotocol,
  });
  server.on('upgrade', (request, socket, head) => {
    const [name, token = ''] = (request.headers['sec-websocket-protocol'] ?? '')
      .split(',')
      .map((part) => part.trim());
    const role: Role | undefined = name === subprotocol ? verifyToken(secret, token) : undefined;
    const apps = role === 'agent' && request.url === '/desktop';
    if (!role || (request.url !== '/' + role && !apps)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(request, socket, head, (peer) => {
      peer.on('error', () => peer.terminate());
      if (apps) operate(peer);
      else if (role === 'agent') relay(peer);
      else if (role === 'phone') greet(peer);
      else watch(peer);
    });
  });
  return {
    server,
    openBrowser,
    close() {
      cut();
      for (const peer of sockets.clients) peer.terminate();
      server.close();
      cdp?.close();
    },
  };
}
