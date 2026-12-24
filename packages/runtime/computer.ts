import { setTimeout as pause } from 'node:timers/promises';
import { socketAddress, subprotocol, ViewerClient } from '../cloud-computer/protocol.js';
import type { Input, Role } from '../cloud-computer/protocol.js';
import { Cdp } from '../control/cdp.js';
import { inTurn, type Turns } from '../control/cloud.js';
import type { RemoteApps } from '../control/computer.js';
import { ToolError } from '../control/contracts.js';
import { isObject, type JsonObject } from '../integrations/contracts.js';
import { ApiError } from '../integrations/errors.js';

export interface CloudView {
  state: 'off' | 'starting' | 'on';
  /** This person has taken over. */
  held: boolean;
  /** Seconds of this month, or -1 before the service said. */
  secondsLeft: number;
  error: string;
}
export interface CloudOptions {
  service(body: JsonObject, ms?: number): Promise<unknown>;
  beatMs?: number;
  /** How long after the last sign of use the session is still kept up. */
  usedMs?: number;
}

const startMs = 5 * 60_000;
const holdMs = 1000;
/** Nobody asked for a picture this long, so the computer stops sending them. */
const lapseMs = 3000;
const mostInputs = 200;

async function remoteApps(socket: WebSocket, turns: Turns): Promise<RemoteApps> {
  const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let next = 0;
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true });
    socket.addEventListener('error', () =>
      reject(new ApiError(503, 'Could not reach the apps of the cloud computer.')),
    );
  });
  socket.addEventListener('message', ({ data }) => {
    const message: unknown = JSON.parse(String(data));
    if (!isObject(message)) return;
    const waiter = waiting.get(Number(message.id));
    waiting.delete(Number(message.id));
    if (typeof message.error === 'string') waiter?.reject(new ToolError(message.error));
    else waiter?.resolve(message.ok);
  });
  socket.addEventListener('close', () => {
    for (const { reject } of waiting.values())
      reject(new ToolError('The cloud computer was turned off.'));
    waiting.clear();
  });
  const turn = inTurn(turns, 'The person used the computer. Look again before you go on.');
  return {
    call: (op, args) =>
      turn(
        () =>
          new Promise((resolve, reject) => {
            if (socket.readyState !== WebSocket.OPEN)
              return reject(new ToolError('The cloud computer was turned off.'));
            const id = ++next;
            waiting.set(id, { resolve, reject });
            socket.send(JSON.stringify({ ...args, id, op }));
          }),
      ),
    close: () => socket.close(),
  };
}

export function createCloudComputer({
  service,
  beatMs = 60_000,
  usedMs = 5 * 60_000,
}: CloudOptions) {
  let state: CloudView['state'] = 'off';
  let held = false;
  let taken = 0;
  let secondsLeft = -1;
  let error = '';
  let busy = false;
  /** Work of Code that is under way. */
  let holds = 0;
  let used = 0;
  let checked = 0;
  let viewer: ViewerClient | undefined;
  let starting: Promise<void> | undefined;
  /** Changes when the person turns it off, so an earlier start gives up. */
  let generation = 0;
  let beat: NodeJS.Timeout | undefined;
  let lapse: NodeJS.Timeout | undefined;
  let watching = 0;
  let picture = { seq: 0, width: 0, height: 0, data: '' };
  const changed = new Set<() => void>();
  const freed = new Set<() => void>();

  const view = (): CloudView => ({ state, held, secondsLeft, error });
  const wake = () => [...changed].forEach((resolve) => resolve());
  const release = () =>
    [...freed].splice(0).forEach((resolve) => (freed.delete(resolve), resolve()));
  const until = (done: () => boolean, ms: number) =>
    new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        changed.delete(check);
        resolve();
      };
      const check = () => done() && finish();
      const timer = setTimeout(finish, ms);
      changed.add(check);
      check();
    });

  async function ask(body: JsonObject, ms?: number): Promise<JsonObject> {
    const answer = await service(body, ms);
    if (!isObject(answer)) throw new ApiError(502, 'The cloud computer did not answer properly.');
    if (typeof answer.secondsLeft === 'number') secondsLeft = answer.secondsLeft;
    return answer;
  }

  function disconnect(): void {
    const open = viewer;
    viewer = undefined;
    clearInterval(beat);
    clearTimeout(lapse);
    open?.close();
    state = 'off';
    held = false;
    watching = 0;
    picture = { seq: picture.seq, width: 0, height: 0, data: '' };
    release();
    wake();
  }

  async function token(role: Role): Promise<{ url: string; token: string }> {
    const answer = await ask({ step: 'token', role });
    if (typeof answer.url !== 'string' || typeof answer.token !== 'string')
      throw new ApiError(502, 'The cloud computer did not answer properly.');
    return { url: answer.url, token: answer.token };
  }

  async function connect(mine: number): Promise<void> {
    let answer = await ask({ step: 'start' }, startMs);
    for (const end = Date.now() + startMs; answer.state === 'starting' && Date.now() < end; ) {
      await pause(2000);
      answer = await ask({ step: 'status' });
    }
    if (answer.state !== 'on') throw new ApiError(503, 'The cloud computer could not start.');
    const access = await token('viewer');
    const client = new ViewerClient(access.url, access.token, {
      frame: ({ width, height, jpeg }) => {
        used = Date.now();
        picture = {
          seq: picture.seq + 1,
          width,
          height,
          data: Buffer.from(jpeg).toString('base64'),
        };
        wake();
      },
      control: (_somebody, me) => {
        if (me && !held) taken++;
        held = me;
        if (!held) release();
        wake();
      },
      closed: () => {
        if (viewer === client) disconnect();
      },
    });
    await client.ready;
    if (mine !== generation) return client.close();
    viewer = client;
    state = 'on';
    used = Date.now();
    beat = setInterval(() => {
      const using = busy || holds > 0 || held || Date.now() - used < usedMs;
      ask({ step: 'status', using })
        .then((answer) => {
          if (answer.state === 'off') disconnect();
        })
        .catch(() => {});
    }, beatMs);
  }

  function start(): Promise<void> {
    if (viewer) return Promise.resolve();
    if (starting) return starting;
    const mine = ++generation;
    state = 'starting';
    error = '';
    starting = connect(mine)
      .catch((reason: unknown) => {
        const message =
          reason instanceof ApiError ? reason.message : 'Could not reach the cloud computer.';
        if (mine === generation) {
          error = message;
          disconnect();
        }
        throw new ApiError(reason instanceof ApiError ? reason.status : 503, message);
      })
      .finally(() => {
        starting = undefined;
      });
    return starting;
  }

  async function control(take: boolean): Promise<CloudView> {
    if (!viewer) throw new ApiError(409, 'The cloud computer is not running.');
    if (take) viewer.take();
    else viewer.give();
    await until(() => held === take, 10_000);
    used = Date.now();
    if (held !== take) throw new ApiError(503, 'The cloud computer did not answer. Try again.');
    return view();
  }

  async function off(step: 'stop' | 'erase'): Promise<CloudView> {
    generation++;
    disconnect();
    error = '';
    await ask({ step }, 90_000);
    return view();
  }

  const steps: Record<string, (body: JsonObject) => Promise<unknown>> = {
    async status() {
      if (state === 'off' && Date.now() - checked > 30_000) {
        checked = Date.now();
        await ask({ step: 'status' }).catch((reason: unknown) => {
          if (reason instanceof ApiError) error = reason.message;
        });
      }
      return view();
    },
    async start() {
      void start().catch(() => {});
      return view();
    },
    stop: () => off('stop'),
    erase: () => off('erase'),
    take: () => control(true),
    give: () => control(false),
    async input(body) {
      if (!held || !viewer) throw new ApiError(409, 'Take over first.');
      const inputs = Array.isArray(body.inputs) ? body.inputs.slice(0, mostInputs) : [];
      for (const input of inputs) if (isObject(input)) viewer.input(input as unknown as Input);
      used = Date.now();
      return { ok: true };
    },
    /** The newest picture, waiting a moment for one when the caller has it already. */
    async view(body) {
      if (viewer) {
        const width = Math.round(Number(body.width) || 640);
        if (width !== watching) viewer.watch((watching = width));
        clearTimeout(lapse);
        lapse = setTimeout(() => {
          viewer?.unwatch();
          watching = 0;
        }, lapseMs);
      }
      const after = Number(body.after) || 0;
      const before = JSON.stringify(view());
      if (viewer)
        await until(() => picture.seq > after || JSON.stringify(view()) !== before, holdMs);
      const { seq, width, height, data } = picture;
      return { ...view(), seq, width, height, ...(seq > after && data ? { data } : {}) };
    },
  };

  const turns: Turns = {
    free: () => (held ? new Promise<void>((resolve) => freed.add(resolve)) : Promise.resolve()),
    taken: () => taken,
  };

  return {
    view,
    start,
    turns,
    /** The DevTools connection of an agent. */
    async agent(): Promise<Cdp> {
      await start();
      const access = await token('agent');
      return Cdp.connect(socketAddress(access.url, 'agent'), [subprotocol, access.token]);
    },
    /** The other apps there, reached the way the helper of this computer is. */
    async apps(): Promise<RemoteApps> {
      await start();
      const access = await token('agent');
      return remoteApps(
        new WebSocket(socketAddress(access.url, 'desktop'), [subprotocol, access.token]),
        turns,
      );
    },
    /** The socket of Code. */
    async code(): Promise<WebSocket> {
      await start();
      const access = await token('agent');
      return new WebSocket(socketAddress(access.url, 'code'), [subprotocol, access.token]);
    },
    hold(): () => void {
      holds++;
      used = Date.now();
      return () => {
        holds--;
        used = Date.now();
      };
    },
    working(on: boolean): void {
      busy = on;
      used = Date.now();
    },
    give: () => (held ? control(false) : Promise.resolve(view())),
    async act(step: string, body: JsonObject): Promise<unknown> {
      if (!Object.hasOwn(steps, step)) throw new ApiError(404, 'Unknown local endpoint.');
      return steps[step]!(body);
    },
    /** The app closes or signs out. The session ends by itself when this does not get through. */
    async close(): Promise<void> {
      generation++;
      if (state === 'off') return;
      await off('stop').catch(() => {});
    },
  };
}
export type CloudComputer = ReturnType<typeof createCloudComputer>;
