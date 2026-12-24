// What a viewer and the cloud computer say to each other. No platform APIs beyond WebSocket,
// so the phone can use it too.
import type { LiveRequest } from '../core/live.js';

export const subprotocol = 'maxelle.computer.1';
export const programPort = 3000;
/** In the home of the program: what phones are checked against. */
export const phonesFile = 'phones.json';
/** `viewer` is a computer of the person. A `phone` sees nothing until it proves it may. */
export type Role = 'agent' | 'viewer' | 'phone';

/** An agent reaches the browser at `agent` and the other apps at `desktop`. */
export const socketAddress = (base: string, role: Role | 'desktop') =>
  base.replace(/^http/, 'ws').replace(/\/$/, '') + '/' + role;

/** Pointer positions are fractions of the page, so the viewer's size does not matter. */
export type Input =
  | {
      kind: 'move' | 'down' | 'up';
      x: number;
      y: number;
      button?: 'left' | 'right';
      count?: number;
    }
  | { kind: 'wheel'; x: number; y: number; dx: number; dy: number }
  | {
      kind: 'key';
      down: boolean;
      key: string;
      code: string;
      keyCode: number;
      modifiers: number;
      text?: string;
    }
  | { kind: 'text'; text: string };

export type ViewerMessage =
  | { t: 'watch'; width: number }
  | { t: 'unwatch' }
  | { t: 'ack'; n: number }
  /** `first`: sent from the computer of the person, which goes before any other viewer. */
  | { t: 'take'; first?: boolean }
  | { t: 'give' }
  | { t: 'input'; input: Input }
  /** The first message of a phone: one signed request per computer it is paired with. */
  | { t: 'hello'; requests: LiveRequest[] }
  /** From a computer of the person: what proves a phone may watch. It replaces its own list. */
  | { t: 'phones'; computer: string; keys: string[] }
  /** From a computer of the person: ends what phones see now. */
  | { t: 'stop-phones' }
  /** A phone's answer to what it was asked before its tap or key goes through. */
  | { t: 'answer'; id: number; yes: boolean };

/** Why a phone is turned away: nothing was handed over yet, no permission, or it was stopped. */
export type Refusal = 'none' | 'not-allowed' | 'stopped';

export type ComputerMessage =
  | ControlMessage
  /** To the computers of the person: how many phones see the screen. */
  | { t: 'watched'; phones: number }
  | { t: 'refused'; why: Refusal }
  /** To a phone: this step stays, so it happens only after a yes. */
  | { t: 'ask'; id: number; text: string }
  /** To a phone: why nothing happened. */
  | { t: 'note'; text: string };

/** `held`: somebody has taken over. `mine`: it is this viewer. */
export interface ControlMessage {
  t: 'control';
  held: boolean;
  mine: boolean;
}

export interface Frame {
  n: number;
  width: number;
  height: number;
  jpeg: Uint8Array;
}

const header = 8;
export function packFrame({ n, width, height, jpeg }: Frame): Uint8Array {
  const bytes = new Uint8Array(header + jpeg.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, n);
  view.setUint16(4, width);
  view.setUint16(6, height);
  bytes.set(jpeg, header);
  return bytes;
}
export function readFrame(data: ArrayBuffer): Frame {
  const view = new DataView(data);
  return {
    n: view.getUint32(0),
    width: view.getUint16(4),
    height: view.getUint16(6),
    jpeg: new Uint8Array(data, header),
  };
}

export interface ViewerEvents {
  frame(frame: Frame): void;
  control(held: boolean, mine: boolean): void;
  closed(): void;
  watched?(phones: number): void;
  refused?(why: Refusal): void;
  ask?(id: number, text: string): void;
  note?(text: string): void;
}

export class ViewerClient {
  #socket: WebSocket;
  ready: Promise<void>;

  /** With `requests` it is a phone. */
  constructor(base: string, token: string, events: ViewerEvents, requests?: LiveRequest[]) {
    const socket = new WebSocket(socketAddress(base, requests ? 'phone' : 'viewer'), [
      subprotocol,
      token,
    ]);
    this.#socket = socket;
    socket.binaryType = 'arraybuffer';
    this.ready = new Promise((resolve, reject) => {
      socket.addEventListener('open', () => {
        if (requests) this.#send({ t: 'hello', requests });
        resolve();
      });
      socket.addEventListener('error', () => reject(new Error('Could not reach the computer.')));
    });
    socket.addEventListener('close', () => events.closed());
    socket.addEventListener('message', ({ data }) => {
      if (typeof data !== 'string') {
        const frame = readFrame(data as ArrayBuffer);
        events.frame(frame);
        this.#send({ t: 'ack', n: frame.n });
        return;
      }
      const message = JSON.parse(data) as ComputerMessage;
      if (message.t === 'control') events.control(message.held, message.mine);
      else if (message.t === 'watched') events.watched?.(message.phones);
      else if (message.t === 'refused') events.refused?.(message.why);
      else if (message.t === 'ask') events.ask?.(message.id, message.text);
      else if (message.t === 'note') events.note?.(message.text);
    });
  }

  #send(message: ViewerMessage): void {
    if (this.#socket.readyState === 1) this.#socket.send(JSON.stringify(message));
  }
  watch = (width: number) => this.#send({ t: 'watch', width });
  unwatch = () => this.#send({ t: 'unwatch' });
  take = (first?: boolean) => this.#send({ t: 'take', ...(first ? { first } : {}) });
  give = () => this.#send({ t: 'give' });
  input = (input: Input) => this.#send({ t: 'input', input });
  phones = (computer: string, keys: string[]) => this.#send({ t: 'phones', computer, keys });
  stopPhones = () => this.#send({ t: 'stop-phones' });
  answer = (id: number, yes: boolean) => this.#send({ t: 'answer', id, yes });
  close = () => this.#socket.close();
}
