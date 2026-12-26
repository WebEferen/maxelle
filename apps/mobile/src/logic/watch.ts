import { liveViewKey, makeLiveRequest, type ApprovalKey, type LiveScope } from '@maxelle/core';
import {
  decodeParcel,
  liveBeatMs,
  liveSilentMs,
  openWire,
  type LiveParcel,
} from '../../../../packages/sync/live-wire.js';
import type { Input } from '../../../../packages/cloud-computer/protocol.js';
import { createHands, encoded, liveIdleMs } from './live.js';

export interface WatchState {
  phase: 'closed' | 'opening' | 'on';
  scope: LiveScope;
  picture?: { uri: string; width: number; height: number } | undefined;
  note: string;
  /** The computer lets this phone use what it sees. */
  may: boolean;
  /** This phone has taken over. */
  mine: boolean;
  /** A step that waits for a second yes. */
  ask?: { id: number; text: string } | undefined;
  /** Why the last tap or key did nothing. */
  told: string;
}

export interface WatchOptions {
  /** The pairing with this computer, if there is one. */
  pair(computer: string): Promise<ApprovalKey | undefined>;
  device(): Promise<string>;
  /** False when nobody can be reached now. */
  send(parcel: LiveParcel): boolean;
  hear(listener: (parcel: unknown) => void): () => void;
  nonce(): string;
  now?: () => number;
}

const answerMs = 15_000;
const asleep = 'Your computer did not answer. Wake it up, open Maxelle there and try again.';
const notes = {
  pair: 'This phone is not added on that computer yet. Add it there in Settings, Account and sync, with Add a phone.',
  'not-allowed':
    'Your computer does not show this yet. Turn it on there in Settings, Account and sync, next to this phone.',
  stopped: 'Somebody at the computer stopped this view. You can watch again in a few minutes.',
  none: asleep,
};

/** Watches one computer of the person, and uses it where that is allowed. Keeps nothing. */
export function createWatchView({ pair, device, send, hear, nonce, now = Date.now }: WatchOptions) {
  const still = { may: false, mine: false, ask: undefined, told: '' };
  let state: WatchState = { phase: 'closed', scope: 'window', note: '', ...still };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<WatchState>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };
  let end: (() => void) | undefined;
  let session = 0;
  let touched = 0;
  let post: ((message: object) => void) | undefined;

  function close(note = ''): void {
    session++;
    end?.();
    end = post = undefined;
    set({ phase: 'closed', picture: undefined, note, ...still });
  }

  async function open(computer: string, scope: LiveScope, width: number): Promise<void> {
    close();
    const mine = session;
    set({ phase: 'opening', scope });
    try {
      const key = await pair(computer);
      if (mine !== session) return;
      if (!key) return close(notes.pair);
      const id = nonce();
      const from = await device();
      const hello = await makeLiveRequest(key, scope, id, new Date(now()));
      const wire = await openWire(await liveViewKey(key.secret, computer, id), id, 'phone');
      if (mine !== session) return;

      let heard = now();
      let queue: Promise<unknown> = Promise.resolve();
      const say = (message: object) =>
        void (queue = queue
          .then(async () => send({ to: computer, from, id, ...(await wire.say(message)) }))
          .catch(() => {}));
      const deaf = hear((value) => {
        const parcel = decodeParcel(value);
        if (!parcel || parcel.to !== from || parcel.from !== computer || parcel.id !== id) return;
        if (parcel.refused) {
          // Anybody on the channel could write this, so it cannot end a view that is open.
          if (state.phase === 'opening') close(notes[parcel.refused] ?? asleep);
          return;
        }
        void wire.open(parcel).then((said) => {
          if (!said || mine !== session) return;
          heard = now();
          if ('frame' in said) {
            say({ t: 'ack', n: said.frame.n });
            return set({ picture: encoded(said.frame), note: '' });
          }
          const { t, text } = said.message;
          if (t === 'control') {
            const mine = said.message.mine === true;
            set({ mine, ...(mine ? {} : { ask: undefined }) });
          } else if (t === 'ask')
            set({ ask: { id: Number(said.message.id), text: String(text) }, told: '' });
          else if (t === 'told') set({ ask: undefined, told: String(text) });
          else if (t === 'ready') {
            set({ phase: 'on', may: said.message.control === true });
            say({ t: 'watch', width });
          } else if (t === 'note') set({ picture: undefined, note: String(text) });
          else if (t === 'bye') close('Your computer ended the view.');
        });
      });
      const late = setTimeout(() => state.phase === 'opening' && close(asleep), answerMs);
      const beat = setInterval(() => {
        if (now() - heard > liveSilentMs) return close('The connection to your computer ended.');
        if (now() - touched >= liveIdleMs)
          return close('Closed after 5 minutes without a touch. Open it again to go on.');
        say({ t: 'beat' });
      }, liveBeatMs);
      end = () => {
        clearTimeout(late);
        clearInterval(beat);
        deaf();
        say({ t: 'bye' });
      };
      post = say;
      touched = now();
      if (!send({ to: computer, from, id, hello }))
        close('Maxelle is not connected right now. Try again in a moment.');
    } catch (error) {
      if (mine === session) close(error instanceof Error ? error.message : String(error));
    }
  }

  /** The computer hears only what is done while this phone is in control. */
  function act(...inputs: Input[]): void {
    touched = now();
    if (!state.mine) return;
    // Anything else done now takes the place of what was asked.
    if (state.ask) post?.({ t: 'answer', id: state.ask.id, yes: false });
    if (state.ask || state.told) set({ ask: undefined, told: '' });
    for (const input of inputs) post?.({ t: 'input', input });
  }
  const tell = (message: object) => {
    touched = now();
    post?.(message);
  };

  return {
    ...createHands(act, now),
    take() {
      set({ told: '' });
      tell({ t: 'take' });
    },
    give: () => tell({ t: 'give' }),
    answer(yes: boolean) {
      if (state.ask) tell({ t: 'answer', id: state.ask.id, yes });
      set({ ask: undefined });
    },
    get state() {
      return state;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    open,
    close,
    touched() {
      // The computer counts too, and does not have to hear of every touch.
      if (now() - touched > 20_000) post?.({ t: 'here' });
      touched = now();
    },
  };
}
export type WatchView = ReturnType<typeof createWatchView>;
