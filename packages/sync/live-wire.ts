/**
 * How a phone and a computer of one person talk while the phone watches: over the channel of the
 * account, sealed with a key only the two of them can make. The service passes on what it cannot
 * read, and nothing can be repeated, swapped or sent back to its sender.
 */
import { packFrame, readFrame, type Frame, type Refusal } from '../cloud-computer/protocol.js';
import type { LiveRequest } from '../core/live.js';

/** What goes over the channel. Only the first message of the phone and a refusal are open. */
export interface LiveParcel {
  to: string;
  from: string;
  /** Of the request that opened the view. */
  id: string;
  hello?: LiveRequest;
  refused?: Refusal;
  /** Goes up with every parcel of one side. */
  c?: number;
  sealed?: string;
}
export type Side = 'phone' | 'computer';

/** The service drops anything over 256 kB. Sealing makes a picture a third larger. */
export const largestPicture = 170_000;
/** A side that heard nothing for this long is alone. */
export const liveSilentMs = 45_000;
export const liveBeatMs = 15_000;

const text = new TextEncoder();
const encode = (bytes: Uint8Array): string => {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 8192)
    binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(binary);
};
const decode = (value: string) => Uint8Array.from(atob(value), (letter) => letter.charCodeAt(0));

export function decodeParcel(value: unknown): LiveParcel | undefined {
  const parcel = (value ?? {}) as Partial<LiveParcel>;
  const { to, from, id, c, sealed } = parcel;
  if ([to, from, id].some((field) => typeof field !== 'string' || !field || field.length > 128))
    return undefined;
  if (sealed !== undefined && (typeof sealed !== 'string' || !Number.isSafeInteger(c)))
    return undefined;
  return parcel as LiveParcel;
}

const picture = 1;
const words = 0;

/** `key` is 64 hex digits. */
export async function openWire(key: string, id: string, side: Side) {
  const raw = Uint8Array.from(key.match(/../g) ?? [], (byte) => parseInt(byte, 16));
  const secret = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
  const other: Side = side === 'phone' ? 'computer' : 'phone';
  const mark = (from: Side, count: number) => text.encode(['maxelle/live', id, from, count].join());
  let sent = 0;
  let heard = 0;

  async function seal(kind: number, content: Uint8Array): Promise<{ c: number; sealed: string }> {
    const c = ++sent;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = new Uint8Array(1 + content.length);
    plain[0] = kind;
    plain.set(content, 1);
    const body = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: mark(side, c) },
        secret,
        plain,
      ),
    );
    const sealed = new Uint8Array(12 + body.length);
    sealed.set(iv);
    sealed.set(body, 12);
    return { c, sealed: encode(sealed) };
  }

  return {
    say: (message: object) => seal(words, text.encode(JSON.stringify(message))),
    show: (frame: Frame) => seal(picture, packFrame(frame)),
    /** Nothing for a parcel that is old, repeated or not from the other side. */
    async open(
      parcel: LiveParcel,
    ): Promise<{ message: Record<string, unknown> } | { frame: Frame } | undefined> {
      const { c, sealed } = parcel;
      if (parcel.id !== id || c === undefined || sealed === undefined || c <= heard)
        return undefined;
      try {
        const bytes = decode(sealed);
        const plain = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: mark(other, c) },
          secret,
          bytes.slice(12),
        );
        if (c <= heard) return undefined;
        heard = c;
        const kind = new Uint8Array(plain)[0];
        if (kind === picture) return { frame: readFrame(plain.slice(1)) };
        const message: unknown = JSON.parse(new TextDecoder().decode(plain.slice(1)));
        return typeof message === 'object' && message
          ? { message: message as Record<string, unknown> }
          : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
export type LiveWire = Awaited<ReturnType<typeof openWire>>;
