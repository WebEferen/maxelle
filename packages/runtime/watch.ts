// Lets a phone of the person see this computer. The phone proves itself with the secret from the
// pairing, and every picture is sealed for that phone alone. It touches something only when the
// person allowed that too.
import type { LiveScope } from '../core/live.js';
import type { Hands } from '../control/hands.js';
import { createLiveSession, type FromPhone, type LiveSurface } from '../control/live.js';
import {
  decodeParcel,
  largestPicture,
  liveSilentMs,
  openWire,
  type LiveParcel,
} from '../sync/live-wire.js';

/** Which phone is watching, for the sign on this computer. */
export interface Watching {
  id: string;
  name: string;
  scope: LiveScope;
  /** It has taken over. */
  controlling: boolean;
}
export interface WatchSource {
  watcher(
    computer: string,
    asking: unknown,
  ): Promise<
    | { phone: { id: string; name: string }; scope: LiveScope; control: boolean; key: string }
    | undefined
  >;
}
/** One picture, JPEG in base64, about as wide as asked. */
export type Shot = (width: number) => Promise<string>;

export interface WatchOptions {
  /** The id of this computer in the synced copy. */
  device(): string | undefined;
  send(parcel: LiveParcel): void;
  shots: Record<LiveScope, Shot>;
  hands: Record<LiveScope, Hands>;
  /** Agents keep still while a phone is in control. */
  hold(on: boolean): void;
  /** Between two pictures. */
  every?: number;
  now?: () => number;
}

/** A phone the person stopped stays out this long. */
const stoppedMs = 10 * 60_000;
const smallest = 480;
const slower = 4;

/** Width and height out of the header of a JPEG file. */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 2; at + 9 < bytes.length; ) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
    at += 2 + view.getUint16(at + 2);
  }
  return undefined;
}

/** Pictures of something that has no film of its own, one at a time and only when it changed. */
export function filmed(shot: Shot, every: number): LiveSurface['film'] {
  return (asked, frame, say) => {
    let ended = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let shown: Buffer | undefined;
    let problem = '';
    let width = Math.min(1600, Math.max(smallest, Math.round(Number(asked) || 0)));
    const take = async () => {
      let wait = every;
      try {
        const jpeg = Buffer.from(await shot(width), 'base64');
        if (ended) return;
        problem = '';
        const size = jpegSize(jpeg);
        if (jpeg.length > largestPicture && width > smallest) {
          width = Math.max(smallest, Math.round(width * 0.75));
          wait = 0;
        } else if (jpeg.length > largestPicture || !size)
          throw new Error('This picture could not be sent.');
        else if (!shown?.equals(jpeg) && frame({ ...size, jpeg })) shown = jpeg;
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        if (!ended && text !== problem) say((problem = text));
        shown = undefined;
        wait = every * slower;
      }
      if (!ended) timer = setTimeout(() => void take(), wait);
    };
    void take();
    return () => {
      ended = true;
      clearTimeout(timer);
    };
  };
}

export function createWatch({
  device,
  send,
  shots,
  hands,
  hold,
  every = 900,
  now = Date.now,
}: WatchOptions) {
  let source: WatchSource | undefined;
  let open:
    | {
        id: string;
        from: string;
        phone: Watching;
        hear(parcel: LiveParcel): void;
        stop(): Promise<void>;
      }
    | undefined;
  const stopped = new Map<string, number>();
  let opening: Promise<unknown> = Promise.resolve();

  async function welcome(parcel: LiveParcel, computer: string): Promise<void> {
    const { from, id } = parcel;
    const refuse = (refused: LiveParcel['refused']) =>
      send({ to: from, from: computer, id, refused });
    // The key of the view is bound to this id, so it has to be the one that was signed.
    if (parcel.hello?.nonce !== id) return;
    const found = await source?.watcher(computer, parcel.hello);
    if (!found) return refuse('not-allowed');
    const { phone, scope, control, key } = found;
    if ((stopped.get(phone.id) ?? 0) > now()) return refuse('stopped');
    await open?.stop();
    const wire = await openWire(key, id, 'computer');
    let listener: ((message: FromPhone) => void) | undefined;
    let left: (() => void) | undefined;
    let heard = now();
    let queue: Promise<unknown> = Promise.resolve();
    const post = (sealed: () => Promise<{ c: number; sealed: string }>) =>
      (queue = queue
        .then(async () => send({ to: from, from: computer, id, ...(await sealed()) }))
        .catch(() => {}));
    const silence = setInterval(() => now() - heard > liveSilentMs && left?.(), 5000);
    const mine = {
      id,
      from,
      phone: { id: phone.id, name: phone.name, scope, controlling: false },
      hear(next: LiveParcel) {
        void wire.open(next).then((said) => {
          if (!said || !('message' in said)) return;
          heard = now();
          const { message } = said;
          if (message.t === 'bye') left?.();
          else if (message.t === 'beat') void post(() => wire.say({ t: 'beat' }));
          else listener?.(message as unknown as FromPhone);
        });
      },
      stop: () => session.stop(),
    };
    const session = createLiveSession({
      phone: phone.name,
      watchOnly: !control,
      now,
      link: {
        listen: (message, closed) => ([listener, left] = [message, closed]),
        send: (message) => void post(() => wire.say(message)),
        frame: (frame) => void post(() => wire.show(frame)),
        close() {
          clearInterval(silence);
          void post(() => wire.say({ t: 'bye' }));
        },
      },
      surface: { ...hands[scope], film: filmed(shots[scope], every) },
      sign(state) {
        mine.phone.controlling = !!state?.controlling;
        hold(mine.phone.controlling);
      },
      ended: () => {
        if (open === mine) open = undefined;
      },
    });
    open = mine;
    void post(() => wire.say({ t: 'ready', control }));
  }

  return {
    /** Given once, when the list of phones is there. */
    phones(from: WatchSource): void {
      source = from;
    },
    hear(value: unknown): void {
      const computer = device();
      const parcel = decodeParcel(value);
      if (!parcel || !computer || parcel.to !== computer) return;
      if (parcel.hello) opening = opening.then(() => welcome(parcel, computer)).catch(() => {});
      else if (open?.id === parcel.id && open.from === parcel.from) open.hear(parcel);
    },
    view: (): Watching | undefined => open?.phone,
    /** The person at this computer ends it, and the phone cannot come straight back. */
    async stop(): Promise<void> {
      if (!open) return;
      stopped.set(open.phone.id, now() + stoppedMs);
      await open.stop();
    },
    /** What a phone may see changed, so it has to ask again. */
    close: async (): Promise<void> => open?.stop(),
  };
}
export type Watch = ReturnType<typeof createWatch>;
