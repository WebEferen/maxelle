import { spawn, spawnSync, type ChildProcessByStdio } from 'node:child_process';
import { accessSync, constants, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import type { Program } from './contracts.js';
import { ApiError } from './errors.js';
import { newClient, type McpConnection } from './mcp.js';

const largestMessage = 8 * 1024 * 1024;

export interface Runner {
  command: string;
  /** What goes before the arguments of the runner itself. */
  args: string[];
  /** Holds the runner, so what it starts finds its neighbours. */
  folder: string;
}
export const installPages = {
  npm: { runner: 'npx', url: 'https://nodejs.org/en/download' },
  pypi: { runner: 'uvx', url: 'https://docs.astral.sh/uv/getting-started/installation/' },
} as const;

export const commandOf = (program: Program): string[] =>
  program.registry === 'npm'
    ? ['npx', '--yes', `${program.package}@${program.version}`, ...program.args]
    : ['uvx', '--from', `${program.package}==${program.version}`, program.package, ...program.args];

/** Where the tools are usually installed. An app started from the dock often has a short PATH. */
export function searchFolders(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home = homedir(),
): string[] {
  const windows = platform === 'win32';
  const { join, isAbsolute, delimiter } = windows ? win32 : posix;
  const at = (base: string | undefined, ...rest: string[]) => (base ? [join(base, ...rest)] : []);
  const nvm = join(env.NVM_DIR || join(home, '.nvm'), 'versions', 'node');
  let versions: string[] = [];
  try {
    if (!windows)
      versions = readdirSync(nvm).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  } catch {
    /* No nvm here. */
  }
  const usual = windows
    ? [
        ...at(env.NVM_SYMLINK),
        ...at(env.ProgramFiles, 'nodejs'),
        ...at(env.LOCALAPPDATA, 'Volta', 'bin'),
        ...at(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'),
        join(home, '.local', 'bin'),
        join(home, '.cargo', 'bin'),
      ]
    : [
        '/opt/homebrew/bin',
        '/usr/local/bin',
        join(home, '.local', 'bin'),
        join(env.VOLTA_HOME || join(home, '.volta'), 'bin'),
        ...versions.map((version) => join(nvm, version, 'bin')),
        join(home, '.cargo', 'bin'),
        '/usr/bin',
        '/bin',
      ];
  const given = (env.PATH ?? env.Path ?? '').split(delimiter);
  // A relative entry would look inside whatever folder the program starts in.
  return [...new Set([...given, ...usual].filter((folder) => isAbsolute(folder)))];
}

function runnable(path: string): boolean {
  try {
    if (process.platform !== 'win32') accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function findRunner(
  registry: Program['registry'],
  folders = searchFolders(),
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = runnable,
): Runner | undefined {
  const name = installPages[registry].runner;
  const { join } = platform === 'win32' ? win32 : posix;
  for (const folder of folders) {
    const command = join(folder, platform === 'win32' ? name + '.exe' : name);
    if (exists(command)) return { command, args: [], folder };
    if (platform !== 'win32' || registry !== 'npm') continue;
    // npx.cmd would need a shell, so Node runs the same script directly.
    const node = join(folder, 'node.exe');
    const script = join(folder, 'node_modules', 'npm', 'bin', 'npx-cli.js');
    if (exists(node) && exists(script)) return { command: node, args: [script], folder };
  }
  return undefined;
}

/** Nothing of the app's own reaches a program: only what it needs to run and what was entered. */
export function childEnvironment(
  runner: Runner,
  settings: Record<string, string>,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const windows = platform === 'win32';
  const kept = [
    'HOME',
    'TMPDIR',
    'LANG',
    ...(windows
      ? [
          'SystemRoot',
          'SystemDrive',
          'WINDIR',
          'ComSpec',
          'PATHEXT',
          'USERPROFILE',
          'HOMEDRIVE',
          'HOMEPATH',
          'APPDATA',
          'LOCALAPPDATA',
          'ProgramData',
          'ProgramFiles',
          'TEMP',
          'TMP',
        ]
      : []),
  ];
  const result: Record<string, string> = {};
  for (const name of kept) if (env[name] !== undefined) result[name] = env[name];
  result.PATH = [...new Set([runner.folder, ...searchFolders(env, platform)])].join(
    windows ? ';' : ':',
  );
  return { ...result, ...settings };
}

/** Takes secret values out of what a program says before anything else reads it. */
export function redactor(secrets: readonly string[]): (text: string) => string {
  const forms = secrets
    .filter((value) => value.length >= 4)
    .flatMap((value) => [value, JSON.stringify(value).slice(1, -1)])
    .sort((a, b) => b.length - a.length);
  return (text) => forms.reduce((left, value) => left.replaceAll(value, '[hidden]'), text);
}

type Child = ChildProcessByStdio<Writable, Readable, null>;

function killTree(child: Child, signal: NodeJS.Signals): void {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32')
      spawnSync(
        win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
        ['/pid', String(child.pid), '/t', '/f'],
        { windowsHide: true, stdio: 'ignore', timeout: 2000 },
      );
    // The program leads its own group, so this reaches everything it started.
    else process.kill(-child.pid, signal);
  } catch {
    /* Already gone. */
  }
}

interface Start {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
}

/** MCP over the input and output of a child. Never a shell, and error output is dropped. */
class Stdio implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  #child: Child | undefined;
  #exited: Promise<void> = Promise.resolve();
  #closed = false;
  readonly #start: Start;
  readonly #read: (line: string) => JSONRPCMessage;

  constructor(start: Start, read: (line: string) => JSONRPCMessage) {
    this.#start = start;
    this.#read = read;
  }

  get closed(): boolean {
    return this.#closed;
  }

  get child(): Child | undefined {
    return this.#child;
  }

  async start(): Promise<void> {
    if (this.#closed) throw new Error('Closed before starting.');
    const { command, args, env, cwd } = this.#start;
    const child = spawn(command, args, {
      cwd,
      env,
      shell: false,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    this.#child = child;
    let held: Buffer[] = [];
    let size = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      let rest = chunk;
      for (let end = rest.indexOf(10); end >= 0; end = rest.indexOf(10)) {
        const line = Buffer.concat([...held, rest.subarray(0, end)]).toString('utf8');
        held = [];
        size = 0;
        rest = rest.subarray(end + 1);
        try {
          this.onmessage?.(this.#read(line));
        } catch {
          /* Programs print other things too. */
        }
      }
      held.push(rest);
      size += rest.length;
      if (size > largestMessage) void this.close();
    });
    child.stdin.on('error', () => {});
    this.#exited = new Promise((resolve) => {
      const gone = () => {
        // Whatever it left running goes with it.
        killTree(child, 'SIGKILL');
        resolve();
        this.#end();
      };
      child.once('exit', gone);
      child.once('error', gone);
    });
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
  }

  async send(message: JSONRPCMessage): Promise<void> {
    const input = this.#child?.stdin;
    if (this.#closed || !input?.writable) throw new Error('The program is not running.');
    input.write(JSON.stringify(message) + '\n');
  }

  async close(): Promise<void> {
    const child = this.#child;
    if (child && child.exitCode === null && child.signalCode === null) {
      child.stdin.end();
      killTree(child, 'SIGTERM');
      // The app waits only a moment for the runtime to end.
      const force = setTimeout(() => killTree(child, 'SIGKILL'), 500);
      await this.#exited;
      clearTimeout(force);
    }
    this.#end();
  }

  #end(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.onclose?.();
  }
}

export interface ProgramsOptions {
  findRunner?: (registry: Program['registry']) => Runner | undefined;
  idleMs?: number;
  startMs?: number;
}
export interface Launch {
  program: Program;
  settings: Record<string, string>;
}
interface Running {
  key: string;
  transport: Stdio;
  started: Promise<McpConnection>;
  client?: McpConnection;
  failed?: ApiError;
  busy: number;
  idle?: NodeJS.Timeout;
}

export const stillStarting = 'The program is still starting. Try again in a moment.';

/** One process per installed program: started on demand, reused, and closed when idle. */
export function createPrograms(
  dir: string,
  {
    findRunner: runnerFor = findRunner,
    idleMs = 5 * 60_000,
    startMs = 10 * 60_000,
  }: ProgramsOptions = {},
) {
  const running = new Map<string, Running>();
  const atExit = () => {
    for (const { transport } of running.values())
      if (transport.child) killTree(transport.child, 'SIGKILL');
  };
  process.on('exit', atExit);
  let closed = false;

  const folder = (id: string) => posix.join(dir, id);

  function missing(registry: Program['registry']): ApiError {
    const { runner, url } = installPages[registry];
    return new ApiError(424, `${runner} was not found on this computer. Install it from ${url}`);
  }

  async function connect(transport: Stdio): Promise<McpConnection> {
    const client = await newClient();
    try {
      await client.connect(transport, { timeout: startMs });
      return client;
    } catch (error) {
      await transport.close();
      throw error;
    }
  }

  async function stop(id: string): Promise<void> {
    const entry = running.get(id);
    if (!entry) return;
    running.delete(id);
    clearTimeout(entry.idle);
    await entry.transport.close();
  }

  function rest(id: string, entry: Running): void {
    clearTimeout(entry.idle);
    if (entry.busy || !entry.client || running.get(id) !== entry) return;
    entry.idle = setTimeout(() => void stop(id), idleMs);
    entry.idle.unref();
  }

  function ensure(id: string, { program, settings }: Launch): Running {
    if (closed) throw new ApiError(503, 'Maxelle is closing.');
    const key = JSON.stringify([program, settings]);
    const current = running.get(id);
    if (current?.key === key) return current;
    if (current) void stop(id);
    const runner = runnerFor(program.registry);
    if (!runner) throw missing(program.registry);
    const [, ...args] = commandOf(program);
    const cwd = folder(id);
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    // Keeps npm from taking a package it finds in a folder above.
    writeFileSync(posix.join(cwd, 'package.json'), '{"private":true}\n');
    const hide = redactor(
      program.settings.filter((item) => item.secret).map((item) => settings[item.name] ?? ''),
    );
    const transport = new Stdio(
      {
        command: runner.command,
        args: [...runner.args, ...args],
        env: childEnvironment(runner, settings),
        cwd,
      },
      (line) => JSON.parse(hide(line)) as JSONRPCMessage,
    );
    const entry: Running = { key, transport, busy: 0, started: connect(transport) };
    running.set(id, entry);
    transport.onclose = () => {
      // A crash after the start is forgotten, so the next use starts it again.
      if (running.get(id) === entry && entry.client) {
        clearTimeout(entry.idle);
        running.delete(id);
      }
    };
    entry.started.then(
      (client) => {
        entry.client = client;
        rest(id, entry);
      },
      (error: unknown) => {
        entry.failed =
          error instanceof ApiError
            ? error
            : new ApiError(
                502,
                (error as { code?: unknown }).code === -32001
                  ? 'The program did not answer in time.'
                  : 'The program stopped while starting. Check its settings and the instructions in its repository.',
              );
      },
    );
    return entry;
  }

  /** False while it is still starting. A failed start is reported once and then forgotten. */
  async function wait(id: string, launch: Launch, ms: number): Promise<boolean> {
    const entry = ensure(id, launch);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      entry.started.then(
        () => {},
        () => {},
      ),
      new Promise<void>((resolve) => (timer = setTimeout(resolve, ms))),
    ]);
    clearTimeout(timer);
    if (entry.failed) {
      if (running.get(id) === entry) running.delete(id);
      throw entry.failed;
    }
    if (running.get(id) !== entry) throw new ApiError(409, 'The program was stopped.');
    return !!entry.client;
  }

  async function connection(id: string, launch: Launch, ms: number): Promise<McpConnection> {
    if (!(await wait(id, launch, ms))) throw new ApiError(503, stillStarting);
    const entry = running.get(id);
    const client = entry?.client;
    if (!entry || !client) throw new ApiError(502, 'The program stopped. Try again.');
    clearTimeout(entry.idle);
    entry.busy++;
    const during = async <T>(work: Promise<T>): Promise<T> => {
      try {
        return await work;
      } catch (error) {
        if (entry.transport.closed)
          throw new ApiError(502, 'The program stopped. It starts again with the next use.');
        throw error;
      }
    };
    return {
      listTools: (params, options) => during(client.listTools(params, options)),
      callTool: (params, schema, options) => during(client.callTool(params, schema, options)),
      // Releases the process. It keeps running for the next call.
      close: async () => {
        entry.busy--;
        rest(id, entry);
      },
    };
  }

  return {
    runner: runnerFor,
    wait,
    connection,
    stop,
    async remove(id: string): Promise<void> {
      await stop(id);
      await rm(folder(id), { recursive: true, force: true }).catch(() => {});
    },
    async close(): Promise<void> {
      closed = true;
      process.off('exit', atExit);
      await Promise.all([...running.keys()].map(stop));
    },
  };
}
