import { createServer, type Server } from 'node:http';
import { WebSocketServer, type WebSocket as Peer } from 'ws';
import { Cdp } from '../control/cdp.js';
import { isObject, type JsonObject } from '../integrations/contracts.js';
import { refusedUrl } from './address.js';
import { allowedEvents, checkCommand, Private } from './filter.js';
import {
  packFrame,
  subprotocol,
  type BrowserInput,
  type ControlMessage,
  type Input,
  type Role,
  type Tab,
  type TabsMessage,
  type ViewerMessage,
} from './protocol.js';
import { verifyToken } from './token.js';

const widest = 1280;
/** Frames on their way to one viewer at most. */
const inFlight = 3;
/** The least time between two frames. Data out of the sandbox costs, so only taking over is smooth. */
const frameMs = (width: number, held: boolean) => (held ? 100 : width <= 640 ? 400 : 200);
const world = 'maxelle-private';
const editable = `(el) => el.matches?.('textarea,input:not([type=checkbox],[type=radio],[type=button],[type=submit])') || el.isContentEditable`;
/** Marks the field the person typed in and reads it, so it can be kept from the agent. */
const markField = `(() => {
  let el = document.activeElement;
  for (;;) {
    const inner = el?.shadowRoot?.activeElement ?? (el?.tagName === 'IFRAME' ? el.contentDocument?.activeElement : null);
    if (!inner) break;
    el = inner;
  }
  if (!el || !(${editable})(el)) return '';
  el.setAttribute('data-maxelle-private', '');
  return String(el.value ?? el.innerText ?? '');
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
  /** The DevTools address of the browser. */
  browser: string;
}

export async function createComputer({
  secret,
  browser,
}: ComputerOptions): Promise<{ server: Server; close(): void }> {
  const hidden = new Private();
  const viewers = new Set<Viewer>();
  const agents = new Set<Agent>();
  const pages = new Map<string, string>();
  const tabs = new Map<string, Tab>();
  let active = '';
  let holder: Viewer | undefined;
  let buttons = 0;
  let typed = '';
  let size = { width: widest, height: 800 };
  let quality = 50;
  let latency = 0;
  let tuned = 0;
  let casting = { session: '', width: 0, quality: 0 };
  let frame: { n: number; bytes: Uint8Array } | undefined;
  let count = 0;
  /** Frames the browser waits to hear about. It draws no faster than they are answered. */
  let unacked: number[] = [];
  let paced: NodeJS.Timeout | undefined;
  let acked = 0;

  const cdp = await Cdp.connect(browser);
  const run = (method: string, params: JsonObject = {}, session = pages.get(active)) =>
    cdp.send(method, params, session).catch(() => ({}) as JsonObject);

  const room = (viewer: Viewer) => viewer.watching && viewer.flying.size < inFlight;
  function deliver(viewer: Viewer): void {
    if (!frame || !room(viewer) || viewer.sent >= frame.n) return;
    viewer.sent = frame.n;
    viewer.flying.set(frame.n, Date.now());
    viewer.socket.send(frame.bytes);
  }
  /** Lets the browser draw the next one, not sooner than the width allows. */
  function proceed(): void {
    if (paced || !unacked.length || ![...viewers].some(room)) return;
    paced = setTimeout(
      () => {
        paced = undefined;
        acked = Date.now();
        void run('Page.screencastFrameAck', { sessionId: unacked.shift()! }, casting.session);
        proceed();
      },
      Math.max(0, acked + frameMs(casting.width, !!holder) - Date.now()),
    );
  }
  function forget(): void {
    clearTimeout(paced);
    paced = undefined;
    unacked = [];
  }
  /** Starts, changes or ends the screencast to fit who is watching. */
  let casts: Promise<unknown> = Promise.resolve();
  const cast = () =>
    (casts = casts.then(async () => {
      const watching = [...viewers].filter((viewer) => viewer.watching);
      const session = watching.length ? (pages.get(active) ?? '') : '';
      const width = session ? Math.min(widest, Math.max(...watching.map((v) => v.width))) : 0;
      if (casting.session === session && casting.width === width && casting.quality === quality) {
        watching.forEach(deliver);
        return;
      }
      forget();
      if (casting.session) await run('Page.stopScreencast', {}, casting.session);
      if (casting.session !== session) frame = undefined;
      casting = { session, width, quality };
      if (session)
        await run(
          'Page.startScreencast',
          { format: 'jpeg', quality, maxWidth: width, maxHeight: widest },
          session,
        );
    }));

  function tellTabs(to: Iterable<Viewer> = viewers): void {
    const message: TabsMessage = { t: 'tabs', tabs: [...tabs.values()], shown: active };
    for (const viewer of to) viewer.socket.send(JSON.stringify(message));
  }
  function describe(info: JsonObject): void {
    const id = String(info.targetId);
    if (!pages.has(id)) return;
    const text = (value: unknown, most: number) =>
      typeof value === 'string' ? value.slice(0, most) : '';
    const tab = { id, title: text(info.title, 200), url: text(info.url, 2000) };
    if (JSON.stringify(tab) === JSON.stringify(tabs.get(id))) return;
    tabs.set(id, tab);
    tellTabs();
  }

  function show(target: string): void {
    if (!pages.has(target) || target === active) return;
    active = target;
    tellTabs();
    void cast();
  }
  cdp.on('Page.screencastFrame', (params, session) => {
    if (session !== casting.session) return;
    const meta = isObject(params.metadata) ? params.metadata : {};
    size = {
      width: Number(meta.deviceWidth) || size.width,
      height: Number(meta.deviceHeight) || size.height,
    };
    frame = {
      n: ++count,
      bytes: packFrame({
        n: count,
        width: size.width,
        height: size.height,
        jpeg: Buffer.from(String(params.data), 'base64'),
      }),
    };
    unacked.push(Number(params.sessionId));
    viewers.forEach(deliver);
    proceed();
  });
  cdp.on('Target.attachedToTarget', (params) => {
    const info = isObject(params.targetInfo) ? params.targetInfo : {};
    if (info.type !== 'page') return;
    const session = String(params.sessionId);
    pages.set(String(info.targetId), session);
    describe(info);
    void run('Page.enable', {}, session);
    void run('Page.setInterceptFileChooserDialog', { enabled: true }, session);
    show(String(info.targetId));
  });
  cdp.on('Target.targetInfoChanged', ({ targetInfo }) => {
    if (isObject(targetInfo)) describe(targetInfo);
  });
  function gone(target: string): void {
    if (!pages.delete(target)) return;
    tabs.delete(target);
    if (!pages.has(active)) {
      active = [...pages.keys()].at(-1) ?? '';
      void cast();
    }
    tellTabs();
  }
  cdp.on('Target.detachedFromTarget', (params) => {
    for (const [target, session] of [...pages]) if (session === params.sessionId) gone(target);
  });
  // A title that changes alone is not announced.
  cdp.on('Page.loadEventFired', (_params, session) => {
    const target = [...pages].find(([, own]) => own === session)?.[0];
    if (target)
      void cdp
        .send('Target.getTargetInfo', { targetId: target })
        .then(({ targetInfo }) => isObject(targetInfo) && describe(targetInfo))
        .catch(() => {});
  });
  // With an agent at work it answers dialogs itself and tells the model about them.
  cdp.on('Page.javascriptDialogOpening', (params, session) => {
    if (agents.size && !holder) return;
    const accept = params.type === 'alert' || params.type === 'beforeunload';
    void run('Page.handleJavaScriptDialog', { accept }, session);
  });
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' });
  await cdp.send('Target.setDiscoverTargets', { discover: true });
  await cdp.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  });

  async function inPage(expression: string): Promise<string> {
    const session = pages.get(active);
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
    return isObject(result) && typeof result.value === 'string' ? result.value : '';
  }

  async function go(where: 'back' | 'forward' | 'reload'): Promise<void> {
    if (where === 'reload') return void (await run('Page.reload'));
    const { entries, currentIndex } = await run('Page.getNavigationHistory');
    const at = Number(currentIndex) + (where === 'back' ? -1 : 1);
    const entry: unknown = Array.isArray(entries) ? entries[at] : undefined;
    if (isObject(entry)) await run('Page.navigateToHistoryEntry', { entryId: entry.id });
  }
  async function newTab(): Promise<void> {
    await cdp.send('Target.createTarget', { url: 'about:blank' });
  }
  async function browse(input: BrowserInput): Promise<void> {
    typed = '';
    if (input.kind === 'open') {
      if (!refusedUrl(input.url)) await run('Page.navigate', { url: input.url });
    } else if (input.kind === 'go') await go(input.where);
    else if (input.kind === 'new-tab') await newTab();
    else {
      if (!pages.has(input.id)) return;
      if (input.what === 'show') {
        await cdp.send('Target.activateTarget', { targetId: input.id });
        show(input.id);
      } else {
        // The browser ends with its last tab, and the computer with it.
        if (pages.size === 1) await newTab();
        await cdp.send('Target.closeTarget', { targetId: input.id });
        gone(input.id);
      }
    }
  }

  async function act(input: Input): Promise<void> {
    if (
      input.kind === 'open' ||
      input.kind === 'go' ||
      input.kind === 'tab' ||
      input.kind === 'new-tab'
    )
      return browse(input);
    if (input.kind === 'text') {
      hidden.add(input.text);
      await run('Input.insertText', { text: input.text });
    } else if (input.kind === 'key') {
      const { down, key, code, keyCode, modifiers, text } = input;
      if (down && text && text !== '\r') hidden.add((typed += text));
      else if (down && key.length > 1 && key !== 'Shift') typed = '';
      await run('Input.dispatchKeyEvent', {
        type: down ? (text ? 'keyDown' : 'rawKeyDown') : 'keyUp',
        key,
        code,
        windowsVirtualKeyCode: keyCode,
        modifiers,
        ...(down && text ? { text, unmodifiedText: text } : {}),
      });
      if (!down) return;
    } else {
      const at = {
        x: Math.min(1, Math.max(0, input.x)) * size.width,
        y: Math.min(1, Math.max(0, input.y)) * size.height,
      };
      if (input.kind === 'wheel')
        await run('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          ...at,
          deltaX: input.dx,
          deltaY: input.dy,
        });
      else {
        const button = input.button ?? 'left';
        if (input.kind !== 'move') {
          typed = '';
          buttons = input.kind === 'down' ? (button === 'left' ? 1 : 2) : 0;
        }
        await run('Input.dispatchMouseEvent', {
          type: { move: 'mouseMoved', down: 'mousePressed', up: 'mouseReleased' }[input.kind],
          ...at,
          buttons,
          button: input.kind === 'move' && !buttons ? 'none' : button,
          clickCount: input.count ?? (input.kind === 'move' ? 0 : 1),
        });
      }
      return;
    }
    hidden.add(await inPage(markField));
  }

  function tell(): void {
    for (const viewer of viewers) {
      const message: ControlMessage = { t: 'control', held: !!holder, mine: holder === viewer };
      viewer.socket.send(JSON.stringify(message));
    }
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
    hidden.add(await inPage(markField));
    await inPage(maskFields);
    holder = undefined;
    typed = '';
    for (const agent of agents) for (const message of agent.waiting.splice(0)) send(agent, message);
    tell();
  }

  /** One thing at a time, so letters arrive in order and control changes between them. */
  let queue: Promise<unknown> = Promise.resolve();
  const next = (work: () => unknown) => (queue = queue.then(work).catch(() => {}));

  function watch(socket: Peer): void {
    const viewer: Viewer = {
      socket,
      width: widest,
      watching: false,
      sent: 0,
      flying: new Map(),
    };
    viewers.add(viewer);
    socket.on('message', (data) => {
      let message: ViewerMessage;
      try {
        message = JSON.parse(String(data)) as ViewerMessage;
      } catch {
        return;
      }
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
          void cast();
        } else deliver(viewer);
        proceed();
      } else if (message.t === 'watch') {
        viewer.width = Math.round(Math.min(widest, Math.max(320, Number(message.width) || widest)));
        if (!viewer.watching) {
          Object.assign(viewer, { watching: true, sent: 0 });
          viewer.flying.clear();
        }
        void cast();
        // What is sent right after the connection opens can get lost on the way.
        tell();
        tellTabs([viewer]);
      } else if (message.t === 'unwatch') {
        viewer.watching = false;
        void cast();
      } else if (message.t === 'take') {
        void next(() => {
          holder ??= viewer;
          tell();
          tellTabs([viewer]);
        });
      } else if (message.t === 'give') {
        void next(() => (holder === viewer ? give() : undefined));
      } else if (message.t === 'input' && isObject(message.input)) {
        const { input } = message;
        void next(() => (holder === viewer ? act(input) : undefined));
      }
    });
    socket.on('close', () => {
      viewers.delete(viewer);
      void next(() => (holder === viewer ? give() : undefined));
      void cast();
    });
    tell();
  }

  function relay(socket: Peer): void {
    const agent: Agent = { socket, waiting: [], shots: new Set() };
    agents.add(agent);
    const upstream = new WebSocket(browser);
    const early: string[] = [];
    upstream.addEventListener('open', () => early.splice(0).forEach((line) => upstream.send(line)));
    upstream.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as JsonObject;
      if (typeof message.method === 'string' && !allowedEvents.has(message.method)) return;
      if (holder) agent.waiting.push(message);
      else send(agent, message);
    });
    upstream.addEventListener('close', () => socket.close());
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
      if (method === 'Target.activateTarget') show(String(checked.params.targetId));
      if (method === 'Page.captureScreenshot') agent.shots.add(id);
      const line = JSON.stringify({
        id,
        method,
        params: checked.params,
        ...(typeof sessionId === 'string' ? { sessionId } : {}),
      });
      if (upstream.readyState === WebSocket.OPEN) upstream.send(line);
      else early.push(line);
    });
    socket.on('close', () => {
      agents.delete(agent);
      upstream.close();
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
    if (!role || request.url !== '/' + role) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(request, socket, head, (peer) => {
      peer.on('error', () => peer.terminate());
      (role === 'agent' ? relay : watch)(peer);
    });
  });
  return {
    server,
    close() {
      forget();
      for (const peer of sockets.clients) peer.terminate();
      server.close();
      cdp.close();
    },
  };
}
