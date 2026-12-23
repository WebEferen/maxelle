import { isObject, type JsonObject } from '../integrations/contracts.js';

type Listener = (params: JsonObject, sessionId: string) => void;

/** A small client for the Chrome DevTools Protocol. */
export class Cdp {
  #socket: WebSocket;
  #next = 0;
  #waiting = new Map<number, { resolve(value: JsonObject): void; reject(error: Error): void }>();
  #listeners = new Map<string, Set<Listener>>();
  closed = false;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener('message', (event) => this.#receive(String(event.data)));
    socket.addEventListener('close', () => {
      this.closed = true;
      for (const { reject } of this.#waiting.values()) reject(new Error('The browser was closed.'));
      this.#waiting.clear();
    });
  }

  static connect(url: string, protocols?: string[]): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url, protocols);
      const client = new Cdp(socket);
      socket.addEventListener('open', () => resolve(client), { once: true });
      socket.addEventListener('error', () => reject(new Error('Could not reach the browser.')), {
        once: true,
      });
    });
  }

  #receive(text: string): void {
    const message: unknown = JSON.parse(text);
    if (!isObject(message)) return;
    if (typeof message.id === 'number') {
      const waiting = this.#waiting.get(message.id);
      this.#waiting.delete(message.id);
      if (isObject(message.error))
        waiting?.reject(new Error(String(message.error.message ?? 'Browser error.')));
      else waiting?.resolve(isObject(message.result) ? message.result : {});
      return;
    }
    for (const listener of this.#listeners.get(String(message.method)) ?? [])
      listener(isObject(message.params) ? message.params : {}, String(message.sessionId ?? ''));
  }

  send(method: string, params: JsonObject = {}, sessionId?: string): Promise<JsonObject> {
    if (this.closed) return Promise.reject(new Error('The browser was closed.'));
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        reject(new Error('The browser did not answer.'));
      }, 20_000);
      this.#waiting.set(id, {
        resolve: (value) => (clearTimeout(timer), resolve(value)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      });
      this.#socket.send(
        JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }),
      );
    });
  }

  on(method: string, listener: Listener): void {
    const all = this.#listeners.get(method) ?? new Set();
    all.add(listener);
    this.#listeners.set(method, all);
  }

  close(): void {
    this.#socket.close();
  }
}
