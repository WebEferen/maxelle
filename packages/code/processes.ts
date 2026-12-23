import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export interface Spawn {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

const supervisor = fileURLToPath(new URL('./supervisor.js', import.meta.url));
const keptRaw = 120_000;

/** Output as plain text: no terminal codes, no other control characters, no text that reorders. */
export function plainOutput(raw: string): string {
  return raw
    .replace(
      /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[P^_X][^\x1b]*(?:\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]?|\x1b[\s\S]?/g,
      '',
    )
    .replace(/\r+\n/g, '\n')
    .replace(/[^\n]*\r(?=[^\n])/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
}

/** The first address on this computer that a program printed. */
export function localAddress(text: string): string | undefined {
  for (const [found] of text.matchAll(
    /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d{2,5})?(?:\/[^\s'"<>)\]]*)?/gi,
  )) {
    const url = found.replace(/[.,;:]+$/, '').replace(/\/\/(?:0\.0\.0\.0|\[::\])/, '//localhost');
    if (!/:(?:47831|11434)(?:\/|$)/.test(url)) return url.slice(0, 200);
  }
  return undefined;
}

export interface Supervised {
  /** Resolves with the exit code when the program and its output have ended. */
  exited: Promise<number>;
  stop(): void;
}

export function supervise(
  { command, args, cwd, env }: Spawn,
  output: (text: string) => void,
): Supervised {
  // Our own program ends everything at once there, which Node cannot.
  const holder = process.platform === 'win32' ? process.env.MAXELLE_CONTROL_BIN : undefined;
  const child: ChildProcess = holder
    ? spawn(holder, ['--held', command, ...args], { cwd, env, windowsHide: true })
    : spawn(process.execPath, [supervisor, JSON.stringify({ command, args, cwd, env })], {
        env: supervisorEnvironment(),
        windowsHide: true,
      });
  child.stdin?.on('error', () => {});
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding('utf8');
    stream?.on('data', output);
  }
  const exited = new Promise<number>((resolve) => {
    let code = 1;
    child.once('error', () => resolve(127));
    child.once('exit', (status) => {
      code = status ?? 143;
      // A program that left the group could hold the pipes open for good.
      setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, 1000).unref();
    });
    child.once('close', () => resolve(code));
  });
  return { exited, stop: () => void child.stdin?.end() };
}

function supervisorEnvironment(): Record<string, string> {
  return process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
}

/** Keeps the end of a long output. */
export function tail(limit = keptRaw) {
  let raw = '';
  return {
    add: (more: string) => {
      raw += more;
      if (raw.length > limit * 1.5) raw = raw.slice(-limit);
    },
    text: (max = limit) => plainOutput(raw.slice(-limit)).slice(-max),
  };
}

const head = 4_000;
const rest = 16_000;

/** Starts a program somewhere and passes on what it prints. */
export type Start = (output: (text: string) => void) => Supervised;

/** One command from start to end, with the middle of a long output left out. */
export async function runOnce(
  begin: Start,
  signal: AbortSignal,
  ms: number,
): Promise<{ code: number; output: string; timedOut: boolean }> {
  signal.throwIfAborted();
  let first = '';
  let total = 0;
  const last = tail(rest * 3);
  const child = begin((text) => {
    if (first.length < head) first += text.slice(0, head - first.length);
    total += text.length;
    last.add(text);
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.stop();
  }, ms);
  signal.addEventListener('abort', child.stop, { once: true });
  try {
    const code = await child.exited;
    const end = last.text(rest);
    const start = plainOutput(first);
    const output =
      total <= rest ? end : `${start}\n(… a long part is left out …)\n${end.slice(-(rest - head))}`;
    return { code, output, timedOut };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', child.stop);
  }
}
