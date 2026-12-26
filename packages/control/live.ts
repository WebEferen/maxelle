import type { ControlMessage, Frame, Input, ViewerMessage } from '../cloud-computer/protocol.js';
import { looksLasting } from './guard.js';

/** What a tap or a key would act on. */
export interface LiveTarget {
  role: string;
  name: string;
  app: string;
  /** Acting on it, or Enter in it, sends what was written. */
  sends?: boolean;
}

/** The window or the screen being watched. */
export interface LiveSurface {
  /** `frame` says whether the picture was sent. `say` tells the phone why there is none. */
  film(
    width: number,
    frame: (picture: Omit<Frame, 'n'>) => boolean,
    say: (text: string) => void,
  ): () => void;
  /** Before the phone takes over. Fails with the reason why it cannot. */
  begin?(touched: () => void): Promise<void>;
  at(x: number, y: number): Promise<LiveTarget | undefined>;
  focused(): Promise<LiveTarget | undefined>;
  input(input: Input): Promise<void>;
  /** Hides what the person typed, before an agent looks again. */
  release(): Promise<void>;
}

export type FromPhone =
  | ViewerMessage
  | { t: 'answer'; id: number; yes: boolean }
  /** The person touched the picture. */
  | { t: 'here' };
export type ToPhone =
  | ControlMessage
  | { t: 'ask'; id: number; text: string }
  | { t: 'note'; text: string }
  /** Why a tap or a key did nothing. The picture goes on. */
  | { t: 'told'; text: string };

/** The way to the phone. Which one it is does not matter here. */
export interface LiveLink {
  listen(message: (message: FromPhone) => void, closed: () => void): void;
  send(message: ToPhone): void;
  frame(frame: Frame): void;
  close(): void;
}

export type LiveEnd = 'stopped' | 'idle' | 'locked' | 'removed' | 'gone';

export const liveIdleMs = 5 * 60_000;
/** After the person at the computer touched it, the phone waits this long. */
export const localFirstMs = 3000;
const inFlight = 3;
/** A picture nobody confirmed by then was lost on the way. */
const lostMs = 8000;

const textual = /text|combo|search|editable|stepper|password/i;
const atWork = 'Somebody is using the computer now. Take over again in a moment.';
const messengers =
  /mail|outlook|slack|discord|whatsapp|telegram|signal|messenger|messages|wiadomo[sś]ci|teams|thunderbird|spark/i;

/** The question a tap needs before it happens, or nothing. Errs on the side of asking. */
function asksClick(target: LiveTarget | undefined, known: Set<string>): string | undefined {
  if (!target) return known.has('') ? undefined : 'Tap by position?';
  if (!target.sends && !(looksLasting(target.name) && target.role !== 'row')) return undefined;
  return `Click "${target.name || 'this button'}" in ${target.app}?`;
}

/** Editors that draw themselves do not say they are one, so an app is asked about once. */
const typing = (target: LiveTarget | undefined) => 'typing ' + (target?.app ?? '');

function asksKey(
  input: Input,
  target: LiveTarget | undefined,
  known: Set<string>,
): string | undefined {
  const enter = input.kind === 'key' && input.down && input.key === 'Enter';
  const writes = !!target && textual.test(target.role);
  if (input.kind === 'text' && !writes)
    return known.has(typing(target))
      ? undefined
      : `No text field is selected${target ? ' in ' + target.app : ''}, so the letters may act as shortcuts. Go on?`;
  const shortcut = input.kind === 'key' && (input.modifiers & 6) !== 0;
  if (enter) {
    if (shortcut || target?.sends || (writes && messengers.test(target.app)))
      return `Send with Enter${target ? ' in ' + target.app : ''}?`;
    return !writes && target && looksLasting(target.name)
      ? `Press "${target.name}" in ${target.app}?`
      : undefined;
  }
  if (input.kind !== 'key' || !input.down || writes) return undefined;
  if (input.key === 'Delete' || input.key === 'Backspace')
    return `Press Delete${target ? ' in ' + target.app : ''}?`;
  return input.key === ' ' && target && looksLasting(target.name)
    ? `Press "${target.name}" in ${target.app}?`
    : undefined;
}

export interface LiveSessionOptions {
  link: LiveLink;
  surface: LiveSurface;
  /** The sign on the computer. It shows as long as the session lives. */
  sign(state: { phone: string; controlling: boolean } | null): void;
  phone: string;
  /** The phone only sees. Nothing it sends touches the computer. */
  watchOnly?: boolean;
  ended?(why: LiveEnd): void;
  now?: () => number;
}

/**
 * One phone watching this computer. What it types is passed on and nowhere kept, and no agent
 * gets it. Buying, sending and deleting ask first, and the person at the computer goes first.
 */
export function createLiveSession({
  link,
  surface,
  sign,
  phone,
  watchOnly = false,
  ended,
  now = Date.now,
}: LiveSessionOptions) {
  let over = false;
  let holds = false;
  let cut: (() => void) | undefined;
  let count = 0;
  let asked = 0;
  let touched = now();
  let local = -Infinity;
  /** A button that was let through and is still held down, and where it went down. */
  let pressed: Extract<Input, { x: number; y: number }> | undefined;
  let pending: { id: number; run: () => Promise<void> } | undefined;
  const flying = new Map<number, number>();
  /** Clicking by position is asked once. */
  const known = new Set<string>();
  let queue: Promise<unknown> = Promise.resolve();

  const tell = () => {
    sign({ phone, controlling: holds });
    link.send({ t: 'control', held: holds, mine: holds });
  };

  /** Lets go where the button went down, so nothing is dropped anywhere. */
  async function letGo(): Promise<void> {
    const at = pressed;
    pressed = undefined;
    if (at) await surface.input({ ...at, kind: 'up' } as Input);
  }

  async function end(why: LiveEnd): Promise<void> {
    if (over) return;
    over = true;
    pending = undefined;
    clearInterval(beat);
    cut?.();
    sign(null);
    link.close();
    await queue;
    await letGo().catch(() => {});
    await surface.release().catch(() => {});
    ended?.(why);
  }

  const beat = setInterval(() => {
    if (now() - touched >= liveIdleMs) void end('idle');
  }, 10_000);

  function ask(text: string, run: () => Promise<void>): void {
    pending = { id: ++asked, run };
    link.send({ t: 'ask', id: asked, text });
  }

  const told = (error: unknown) =>
    over || link.send({ t: 'told', text: error instanceof Error ? error.message : String(error) });

  const free = () => holds && !over && !pending && now() - local >= localFirstMs;

  async function enter(given: Input): Promise<void> {
    if (!free()) return;
    // A line break would press Enter past the question it needs.
    const input: Input =
      given.kind === 'text'
        ? { kind: 'text', text: given.text.replace(/[\u0000-\u001f\u007f]+/g, ' ') }
        : given;
    if (input.kind === 'move' || input.kind === 'wheel') return surface.input(input);
    if (input.kind === 'up') {
      if (!pressed) return;
      // Letting go on something lasting would be a drop onto it.
      const target = await surface.at(input.x, input.y);
      if (target && asksClick(target, known)) return letGo();
      pressed = undefined;
      return surface.input(input);
    }
    const target =
      input.kind === 'down' ? await surface.at(input.x, input.y) : await surface.focused();
    const question =
      input.kind === 'down' ? asksClick(target, known) : asksKey(input, target, known);
    if (!question) {
      if (input.kind === 'down') pressed = input;
      return surface.input(input);
    }
    ask(question, async () => {
      // What was asked about has to be what is still there.
      const still =
        input.kind === 'down' ? await surface.at(input.x, input.y) : await surface.focused();
      if (JSON.stringify(still) !== JSON.stringify(target))
        return void told('The screen changed, so nothing was done. Try again.');
      if (input.kind === 'text') {
        if (/^(?:AX|custom)/.test(target?.role ?? '')) known.add(typing(target));
      } else if (!target) known.add('');
      await surface.input(input);
      if (input.kind === 'down') await surface.input({ ...input, kind: 'up' });
      else if (input.kind === 'key')
        await surface.input({ ...input, down: false, text: undefined });
    });
  }

  /** The person at the computer pressed a key or moved the pointer. */
  function localInput(): void {
    local = now();
    pending = undefined;
    void next(letGo);
    if (!holds) return;
    holds = false;
    void next(() => surface.release());
    tell();
    told(atWork);
  }

  const next = (work: () => Promise<void>) => (queue = queue.then(work).catch(told));

  link.listen(
    (message) => {
      if (over) return;
      if (message.t !== 'ack') touched = now();
      if (message.t === 'ack') {
        // One confirmation covers what was sent before it, in case an earlier one got lost.
        for (const n of flying.keys()) if (n <= message.n) flying.delete(n);
      } else if (message.t === 'watch') {
        cut?.();
        flying.clear();
        cut = surface.film(
          message.width,
          (picture) => {
            for (const [n, at] of flying) if (now() - at > lostMs) flying.delete(n);
            if (over || flying.size >= inFlight) return false;
            flying.set(++count, now());
            link.frame({ ...picture, n: count });
            return true;
          },
          (text) => over || link.send({ t: 'note', text }),
        );
        tell();
      } else if (message.t === 'unwatch') {
        cut?.();
        cut = undefined;
      } else if (watchOnly) return;
      else if (message.t === 'take') {
        void next(async () => {
          if (over || holds) return;
          await surface.begin?.(localInput);
          if (over) return surface.release();
          holds = now() - local >= localFirstMs;
          if (!holds) {
            await surface.release();
            told(atWork);
          }
          tell();
        });
      } else if (message.t === 'give') {
        holds = false;
        pending = undefined;
        void next(letGo);
        void next(() => surface.release());
        tell();
      } else if (message.t === 'input') void next(() => enter(message.input));
      else if (message.t === 'answer' && pending?.id === message.id) {
        const { run } = pending;
        pending = undefined;
        if (message.yes) void next(async () => (free() ? run() : undefined));
      }
    },
    () => void end('gone'),
  );
  sign({ phone, controlling: false });

  return {
    localInput,
    stop: () => end('stopped'),
    locked: () => end('locked'),
    removed: () => end('removed'),
  };
}
