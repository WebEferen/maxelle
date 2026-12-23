// What a viewer and the cloud computer say to each other. No platform APIs beyond WebSocket,
// so the phone can use it too.

export const subprotocol = 'maxelle.computer.1';
export const programPort = 3000;
export type Role = 'agent' | 'viewer';

export const socketAddress = (base: string, role: Role) =>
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
  | { kind: 'text'; text: string }
  | BrowserInput;

/** What the person does with the browser around the page. */
export type BrowserInput =
  | { kind: 'open'; url: string }
  | { kind: 'go'; where: 'back' | 'forward' | 'reload' }
  | { kind: 'tab'; id: string; what: 'show' | 'close' }
  | { kind: 'new-tab' };

export type ViewerMessage =
  | { t: 'watch'; width: number }
  | { t: 'unwatch' }
  | { t: 'ack'; n: number }
  | { t: 'take' }
  | { t: 'give' }
  | { t: 'input'; input: Input };

/** `held`: somebody has taken over. `mine`: it is this viewer. */
export interface ControlMessage {
  t: 'control';
  held: boolean;
  mine: boolean;
}

export interface Tab {
  id: string;
  title: string;
  url: string;
}
export interface TabsMessage {
  t: 'tabs';
  tabs: Tab[];
  /** The one in the picture. */
  shown: string;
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
  tabs?(tabs: Tab[], shown: string): void;
  closed(): void;
}

export class ViewerClient {
  #socket: WebSocket;
  ready: Promise<void>;

  constructor(base: string, token: string, events: ViewerEvents) {
    const socket = new WebSocket(socketAddress(base, 'viewer'), [subprotocol, token]);
    this.#socket = socket;
    socket.binaryType = 'arraybuffer';
    this.ready = new Promise((resolve, reject) => {
      socket.addEventListener('open', () => resolve());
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
      const message = JSON.parse(data) as ControlMessage | TabsMessage;
      if (message.t === 'control') events.control(message.held, message.mine);
      else if (message.t === 'tabs') events.tabs?.(message.tabs, message.shown);
    });
  }

  #send(message: ViewerMessage): void {
    if (this.#socket.readyState === 1) this.#socket.send(JSON.stringify(message));
  }
  watch = (width: number) => this.#send({ t: 'watch', width });
  unwatch = () => this.#send({ t: 'unwatch' });
  take = () => this.#send({ t: 'take' });
  give = () => this.#send({ t: 'give' });
  input = (input: Input) => this.#send({ t: 'input', input });
  close = () => this.#socket.close();
}
