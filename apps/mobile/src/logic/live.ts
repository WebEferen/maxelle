import type {
  Frame,
  Input,
  Refusal,
  ViewerEvents,
} from '../../../../packages/cloud-computer/protocol.js';
import type { LiveRequest } from '../../../../packages/core/live.js';

/** How the phone talks to a computer it watches. The cloud computer's viewer is one of these. */
export interface ComputerLink {
  ready: Promise<void>;
  watch(width: number): void;
  take(): void;
  give(): void;
  input(input: Input): void;
  answer(id: number, yes: boolean): void;
  close(): void;
}
export type Connect = (
  url: string,
  token: string,
  events: ViewerEvents,
  requests: LiveRequest[],
) => ComputerLink;

const refusals: Record<Refusal, string> = {
  none: 'Open Maxelle on your computer while the cloud computer is on, then watch again. It tells the cloud computer which phones may watch.',
  'not-allowed':
    'Your computer does not let this phone see the cloud computer. Turn it on there under Approve from your phone, then watch again.',
  stopped: 'Your computer stopped this view. You can watch again in a few minutes.',
};

export interface LiveState {
  phase: 'closed' | 'opening' | 'on';
  /** This phone has taken over, or somebody else has. */
  mine: boolean;
  held: boolean;
  picture?: { uri: string; width: number; height: number };
  /** A step that waits for a second yes. */
  ask?: { id: number; text: string };
  note: string;
}

export const liveIdleMs = 5 * 60_000;
const beatMs = 60_000;
const startMs = 90_000;

interface Options {
  /** The service that starts the cloud computer and lets a viewer in. */
  computer(step: 'start' | 'status' | 'token' | 'stop', using?: boolean): Promise<unknown>;
  connect: Connect;
  /** Proves to the cloud computer that a computer allowed this phone. */
  requests(): Promise<LiveRequest[]>;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

export const encoded = ({ jpeg, width, height }: Frame) => {
  let bytes = '';
  for (let at = 0; at < jpeg.length; at += 8192)
    bytes += String.fromCharCode(...jpeg.subarray(at, at + 8192));
  return { uri: 'data:image/jpeg;base64,' + btoa(bytes), width, height };
};
const key = (name: 'Enter' | 'Backspace', down: boolean): Input => ({
  kind: 'key',
  down,
  key: name,
  code: name,
  keyCode: name === 'Enter' ? 13 : 8,
  modifiers: 0,
  ...(down && name === 'Enter' ? { text: '\r' } : {}),
});

export function createLiveView({
  computer,
  connect,
  requests,
  now = Date.now,
  wait = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
}: Options) {
  let state: LiveState = { phase: 'closed', mine: false, held: false, note: '' };
  const listeners = new Set<() => void>();
  let link: ComputerLink | undefined;
  let beat: ReturnType<typeof setInterval> | undefined;
  let touched = 0;
  /** Changes on every close, so an opening that is under way gives up. */
  let session = 0;
  const set = (patch: Partial<LiveState>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };

  /** Nothing is kept of what was on the screen. */
  function close(note = ''): void {
    session++;
    clearInterval(beat);
    const open = link;
    link = undefined;
    if (state.mine) open?.give();
    open?.close();
    set({ phase: 'closed', mine: false, held: false, picture: undefined, ask: undefined, note });
  }

  const asked = async (step: 'start' | 'status' | 'token', using?: boolean) =>
    (await computer(step, using)) as { state?: string; url?: unknown; token?: unknown };

  async function open(width: number): Promise<void> {
    close();
    const mine = session;
    set({ phase: 'opening' });
    try {
      let answer = await asked('start');
      for (const end = now() + startMs; answer.state === 'starting' && now() < end; ) {
        await wait(2000);
        if (mine !== session) return;
        answer = await asked('status');
      }
      const access = answer.state === 'on' ? await asked('token') : {};
      if (typeof access.url !== 'string' || typeof access.token !== 'string')
        throw new Error('The cloud computer could not start.');
      const signed = await requests();
      if (mine !== session) return;
      const events: ViewerEvents = {
        frame: (frame) => {
          if (link === made) set({ picture: encoded(frame) });
        },
        control: (held, own) => {
          if (link === made) set({ held, mine: own, ...(own ? {} : { ask: undefined }) });
        },
        ask: (id, text) => {
          if (link === made) set({ ask: { id, text }, note: '' });
        },
        note: (note) => {
          if (link === made) set({ ask: undefined, note });
        },
        closed: () => {
          if (link === made)
            close(
              state.phase === 'on'
                ? 'The connection to the computer ended.'
                : 'Could not reach the screen of the cloud computer. If it was on before an update, turn it off on your computer and watch again.',
            );
        },
        refused: (why) => {
          if (link === made) close(refusals[why]);
        },
      };
      const made: ComputerLink = connect(access.url, access.token, events, signed);
      link = made;
      await made.ready;
      if (mine !== session) return made.close();
      made.watch(width);
      touched = now();
      set({ phase: 'on' });
      beat = setInterval(() => {
        if (now() - touched >= liveIdleMs)
          return close('Closed after 5 minutes without a touch. Open it again to go on.');
        asked('status', true)
          .then((status) => {
            if (mine === session && status.state === 'off') close('The computer was turned off.');
          })
          .catch(() => {});
      }, beatMs);
    } catch (error) {
      if (mine === session) close(error instanceof Error ? error.message : String(error));
    }
  }

  /** Only what is done while this phone is in control reaches the computer. */
  function send(...inputs: Input[]): void {
    touched = now();
    if (!state.mine) return;
    // Anything else done now takes the place of what was asked.
    if (state.ask || state.note) set({ ask: undefined, note: '' });
    for (const input of inputs) link?.input(input);
  }

  return {
    get state() {
      return state;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    open,
    close,
    async turnOff(): Promise<void> {
      close();
      await computer('stop').catch((error: unknown) =>
        set({ note: error instanceof Error ? error.message : String(error) }),
      );
    },
    answer(yes: boolean) {
      touched = now();
      const asked = state.ask;
      if (!asked) return;
      set({ ask: undefined });
      link?.answer(asked.id, yes);
    },
    take() {
      touched = now();
      link?.take();
    },
    give() {
      touched = now();
      link?.give();
    },
    touched() {
      touched = now();
    },
    tap: (x: number, y: number) =>
      send(
        { kind: 'down', x, y, button: 'left', count: 1 },
        { kind: 'up', x, y, button: 'left', count: 1 },
      ),
    scroll: (direction: 1 | -1) =>
      send({ kind: 'wheel', x: 0.5, y: 0.5, dx: 0, dy: direction * 400 }),
    type: (text: string) => text && send({ kind: 'text', text: text.slice(0, 4000) }),
    press: (name: 'Enter' | 'Backspace') => send(key(name, true), key(name, false)),
  };
}

export type LiveView = ReturnType<typeof createLiveView>;
