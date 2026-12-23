import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { isObject, type JsonObject } from '../integrations/contracts.js';
import type { Input } from './protocol.js';

export const display = ':7';
export const size = { width: 1280, height: 800 };

export interface Picture {
  width: number;
  /** JPEG quality, 30 to 65. */
  quality: number;
  /** Pictures in a second at most. A screen that stands still gives none. */
  rate: number;
  /** Off while the person is in control: their own pointer is there already, and never late. */
  pointer: boolean;
}
/** The desktop: its picture, its keys and pointer, and the helper that reads the apps. */
export interface Screen {
  film(picture: Picture, onFrame: (jpeg: Uint8Array) => void): () => void;
  input(input: Input): Promise<void>;
  ask(op: string, args: JsonObject): Promise<unknown>;
}

/**
 * Cuts a stream of JPEG files into its pictures and leaves out the ones that repeat. The end
 * marker appears nowhere inside one, and the same screen always gives the same bytes.
 */
export function pictures(onFrame: (jpeg: Uint8Array) => void) {
  let last: Buffer | undefined;
  let rest: Buffer = Buffer.alloc(0);
  let from = 0;
  return (chunk: Buffer) => {
    rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    for (;;) {
      const end = rest.indexOf('\xff\xd9', Math.max(0, from - 1), 'latin1');
      if (end < 0) break;
      const picture = rest.subarray(0, end + 2);
      if (!last?.equals(picture)) onFrame((last = Buffer.from(picture)));
      rest = rest.subarray(end + 2);
      from = 0;
    }
    from = rest.length;
  };
}

const named: Record<string, string> = {
  Enter: 'Return',
  Escape: 'Escape',
  Tab: 'Tab',
  Backspace: 'BackSpace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'Prior',
  PageDown: 'Next',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ' ': 'space',
};
const wheelStep = 60;

/** What xdotool has to do for one thing the person did. Empty when there is nothing to do. */
export function commandsFor(input: Input): string[] {
  if (input.kind === 'text') return [];
  if (input.kind === 'key') {
    if (!input.down) return [];
    const { key, modifiers } = input;
    const point = [...key].length === 1 ? key.codePointAt(0)! : 0;
    const name =
      (Object.hasOwn(named, key) ? named[key] : undefined) ??
      (/^F([1-9]|1[0-2])$/.test(key) ? key : undefined) ??
      (point > 31 ? 'U' + point.toString(16).toUpperCase().padStart(4, '0') : undefined);
    if (!name) return [];
    const held = [
      modifiers & 2 ? 'ctrl' : '',
      modifiers & 1 ? 'alt' : '',
      // A letter arrives as it was typed, capital or not.
      modifiers & 8 && (!point || modifiers & 3 || key === ' ') ? 'shift' : '',
    ].filter(Boolean);
    return ['key', [...held, name].join('+')];
  }
  const place = (at: number, whole: number) =>
    String(Math.round(Math.min(1, Math.max(0, Number(at) || 0)) * (whole - 1)));
  const move = ['mousemove', place(input.x, size.width), place(input.y, size.height)];
  if (input.kind === 'move') return move;
  if (input.kind === 'wheel') {
    const turns = (delta: number, less: string, more: string) => {
      const times = Math.min(20, Math.ceil(Math.abs(Number(delta) || 0) / wheelStep));
      return times
        ? ['click', '--repeat', String(times), '--delay', '4', delta < 0 ? less : more]
        : [];
    };
    return [...move, ...turns(input.dy, '4', '5'), ...turns(input.dx, '6', '7')];
  }
  if (input.kind !== 'down' && input.kind !== 'up') return [];
  return [
    ...move,
    input.kind === 'down' ? 'mousedown' : 'mouseup',
    input.button === 'right' ? '3' : '1',
  ];
}

const env = { ...process.env, DISPLAY: display };

function xdotool(args: string[], text?: string): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn('xdotool', args, { env, stdio: ['pipe', 'ignore', 'ignore'] });
    child.once('error', () => resolve());
    child.once('exit', () => resolve());
    child.stdin.on('error', () => {});
    child.stdin.end(text);
  });
}

function film({ width, quality, rate, pointer }: Picture, onFrame: (jpeg: Uint8Array) => void) {
  let child: ChildProcess | undefined;
  let ended = false;
  let again: NodeJS.Timeout | undefined;
  const start = () => {
    child = spawn(
      'ffmpeg',
      [
        ...['-loglevel', 'error', '-f', 'x11grab', '-framerate', String(rate)],
        ...['-draw_mouse', pointer ? '1' : '0'],
        ...['-video_size', `${size.width}x${size.height}`, '-i', display],
        ...['-vf', `scale=${width & ~1}:-2`, '-fps_mode', 'passthrough'],
        ...['-c:v', 'mjpeg', '-q:v', String(Math.round((75 - quality) / 4))],
        ...['-f', 'image2pipe', '-flush_packets', '1', '-'],
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    child.stdout!.on('data', pictures(onFrame));
    child.once('error', () => {});
    child.once('exit', () => {
      if (!ended) again = setTimeout(start, 500);
    });
  };
  start();
  return () => {
    ended = true;
    clearTimeout(again);
    child?.kill('SIGKILL');
  };
}

/** `session` ends as the helper, which answers JSON lines. */
export function createScreen(session: ChildProcess): Screen {
  const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let count = 0;
  session.stdin!.on('error', () => {});
  createInterface({ input: session.stdout! }).on('line', (line) => {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!isObject(message)) return;
    const waiter = waiting.get(Number(message.id));
    waiting.delete(Number(message.id));
    if (typeof message.error === 'string') waiter?.reject(new Error(message.error));
    else waiter?.resolve(message.ok ?? null);
  });
  return {
    film,
    async input(input) {
      if (input.kind === 'text') {
        // Letters no key of the layout has take the desktop a moment to learn.
        const delay = /[^\0-\u024f]/.test(input.text) ? '40' : '4';
        for (const [index, line] of input.text.replaceAll('\r', '').split('\n').entries()) {
          if (index) await xdotool(['key', 'Return']);
          if (line) await xdotool(['type', '--delay', delay, '--file', '-'], line);
        }
        return;
      }
      const commands = commandsFor(input);
      if (commands.length) await xdotool(commands);
    },
    ask(op, args) {
      const id = ++count;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new Error('The apps did not answer in time.'));
        }, 19_000);
        waiting.set(id, {
          resolve: (value) => (clearTimeout(timer), resolve(value)),
          reject: (error) => (clearTimeout(timer), reject(error)),
        });
        session.stdin!.write(JSON.stringify({ ...args, id, op }) + '\n');
      });
    },
  };
}
