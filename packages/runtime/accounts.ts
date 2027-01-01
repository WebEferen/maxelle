import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { LocalProgram } from '../providers/agents.js';
import { createPrograms, type Programs } from './programs.js';

/**
 * Sign-in runs in the vendors' own CLIs and on their own pages. This process never sees a password
 * or a token: it starts the flow, learns whether it worked and keeps a separate profile for Maxelle.
 */
export const accountProviders = ['codex-sdk', 'claude-sdk'] as const;
export type AccountProvider = (typeof accountProviders)[number];
export interface AccountStatus {
  state: 'signed-out' | 'signing-in' | 'signed-in';
  label: string;
  error: string;
  /** A program already on this computer can answer, or does. */
  program?: 'found' | 'used';
}
/** How much of the plan is used. A plan can have a short and a long window at once. */
export interface AccountLimits {
  reached: boolean;
  windows: { used: number; minutes: number; resetsAt: string }[];
}
export interface AccountHost {
  start(provider: AccountProvider, args: readonly string[]): ChildProcessWithoutNullStreams;
  openUrl(url: string): void;
  programs?: Programs;
}
export interface Accounts {
  statuses(): Promise<Record<AccountProvider, AccountStatus>>;
  login(provider: AccountProvider): Promise<void>;
  cancel(provider: AccountProvider): Promise<void>;
  logout(provider: AccountProvider): Promise<void>;
  /** Replies of this provider come from the program the person signed in to on their own. */
  use(provider: AccountProvider): Promise<void>;
  /** That program while it is the choice. Throws when it cannot answer now. */
  program(provider: AccountProvider): Promise<LocalProgram | undefined>;
  /** Undefined when there is no plan here, or it does not say. */
  limits(): Promise<AccountLimits | undefined>;
  /** The profile directory while signed in, otherwise undefined. */
  profile(provider: AccountProvider): Promise<string | undefined>;
  /** Runs a turn in the Codex profile and removes what the CLI recorded about it. */
  withCodex<T>(run: (home: string) => Promise<T>): Promise<T>;
  codexRequest(method: string, params: Record<string, unknown>): Promise<unknown>;
  close(): void;
}

const loginLimit = 10 * 60_000;
const requestLimit = 15_000;
const signedOut: AccountStatus = { state: 'signed-out', label: '', error: '' };
const failed = 'Sign-in did not finish. Try again.';
/**
 * Anthropic approved the use of a Claude plan through the Claude Code the person installed and
 * signed in to, unmodified and on their own computer. Not for Maxelle's own sign-in, a phone or
 * the cloud.
 */
export const claudePlanOpen: boolean = true;
const programNames = { 'codex-sdk': 'codex', 'claude-sdk': 'claude' } as const;
export const programSignedOut = {
  'codex-sdk': 'Sign in to Codex on this computer, then try again.',
  'claude-sdk': 'Sign in to Claude Code on this computer, then try again.',
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Codex names the limits in seconds since 1970. The account id and offers stay here. */
export function decodeLimits(value: unknown): AccountLimits | undefined {
  const limits = isRecord(value) && isRecord(value.rateLimits) ? value.rateLimits : undefined;
  if (!limits) return undefined;
  const windows = [limits.primary, limits.secondary].flatMap((window) => {
    if (!isRecord(window) || typeof window.usedPercent !== 'number') return [];
    const resets = typeof window.resetsAt === 'number' ? new Date(window.resetsAt * 1000) : null;
    return [
      {
        used: Math.min(100, Math.max(0, Math.round(window.usedPercent))),
        minutes: typeof window.windowDurationMins === 'number' ? window.windowDurationMins : 0,
        resetsAt: resets && Number.isFinite(resets.getTime()) ? resets.toISOString() : '',
      },
    ];
  });
  return windows.length
    ? { reached: typeof limits.rateLimitReachedType === 'string', windows }
    : undefined;
}

/** Only OpenAI's own sign-in page may be opened. */
export function trustedSignIn(value: unknown): string {
  const url = typeof value === 'string' && value.length < 8192 ? URL.parse(value) : null;
  if (url?.protocol !== 'https:' || url.host !== 'auth.openai.com' || url.username)
    throw new Error('Unexpected sign-in address.');
  return url.href;
}

/** The credential store the CLI uses, and an environment without unrelated credentials. */
export const codexStore = process.platform === 'linux' ? 'auto' : 'keyring';
export function accountEnvironment(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  // The system credential store is found through the real home directory.
  for (const key of [
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'USER',
    'LOGNAME',
    'PATH',
    'Path',
    'PATHEXT',
    'SystemRoot',
    'WINDIR',
    'COMSPEC',
    'TMPDIR',
    'TMP',
    'TEMP',
    'LANG',
    'LC_ALL',
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'XDG_RUNTIME_DIR',
    'DBUS_SESSION_BUS_ADDRESS',
  ]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  return { ...env, ...extra };
}

function claudeBinary(): string {
  const { resolve } = createRequire(import.meta.url);
  const file = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const base = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
  for (const name of [base, base + '-musl']) {
    try {
      return resolve(`${name}/${file}`);
    } catch {
      /* Only the package for this platform is installed. */
    }
  }
  throw new Error('The Claude runtime is missing.');
}

export function accountHost(directory: string): AccountHost {
  return {
    programs: createPrograms(),
    start(provider, args) {
      const options = { stdio: 'pipe', windowsHide: true, cwd: directory } as const;
      if (provider === 'claude-sdk')
        return spawn(claudeBinary(), [...args], {
          ...options,
          env: accountEnvironment({ CLAUDE_CONFIG_DIR: join(directory, 'claude') }),
        });
      const cli = createRequire(import.meta.url).resolve('@openai/codex/bin/codex.js');
      return spawn(
        process.execPath,
        [cli, '-c', `cli_auth_credentials_store="${codexStore}"`, ...args],
        { ...options, env: accountEnvironment({ CODEX_HOME: join(directory, 'codex') }) },
      );
    },
    openUrl(url) {
      const [command, args]: [string, string[]] =
        process.platform === 'darwin'
          ? ['/usr/bin/open', [url]]
          : process.platform === 'win32'
            ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
            : ['xdg-open', [url]];
      spawn(command, args, { stdio: 'ignore', detached: true })
        .on('error', () => {})
        .unref();
    },
  };
}

interface Rpc {
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  next(method: string, limit: number): Promise<Record<string, unknown>>;
  close(): void;
}
/** Newline-delimited JSON over the pipes of `codex app-server`. */
async function openRpc(child: ChildProcessWithoutNullStreams): Promise<Rpc> {
  type Waiter = { done(value: unknown): void; fail(error: Error): void };
  const waiting = new Map<string, Waiter>();
  let buffer = '';
  let sequence = 0;
  const end = () => {
    for (const waiter of waiting.values()) waiter.fail(new Error('The account service stopped.'));
    waiting.clear();
    child.kill();
  };
  child.on('error', end).on('exit', end);
  child.stdin.on('error', () => {});
  child.stderr.resume();
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    buffer += chunk;
    if (buffer.length > 4_000_000) return end();
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isRecord(message)) continue;
      const key = typeof message.method === 'string' ? message.method : String(message.id);
      const waiter = waiting.get(key);
      if (!waiter) continue;
      waiting.delete(key);
      if (message.error) waiter.fail(new Error('The account service refused the request.'));
      else waiter.done('method' in message ? message.params : message.result);
    }
  });
  const wait = (key: string, limit: number) =>
    new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(key);
        reject(new Error('The account service timed out.'));
      }, limit);
      waiting.set(key, {
        done: (value) => (clearTimeout(timer), resolve(value)),
        fail: (error) => (clearTimeout(timer), reject(error)),
      });
    });
  const request = (method: string, params: Record<string, unknown>) => {
    const id = ++sequence;
    const reply = wait(String(id), requestLimit);
    child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    return reply;
  };
  try {
    await request('initialize', {
      clientInfo: { name: 'maxelle', title: 'Maxelle', version: '0.2.0' },
    });
  } catch (error) {
    end();
    throw error;
  }
  child.stdin.write('{"method":"initialized"}\n');
  return {
    request,
    async next(method, limit) {
      const value = await wait(method, limit);
      return isRecord(value) ? value : {};
    },
    close: end,
  };
}

async function output(child: ChildProcessWithoutNullStreams, limit: number): Promise<string> {
  child.stdin.on('error', () => {});
  child.stderr.resume();
  let text = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    if (text.length < 100_000) text += chunk;
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => child.kill(), limit);
    child
      .on('error', (error) => (clearTimeout(timer), reject(error)))
      .on('close', () => (clearTimeout(timer), resolve()));
  });
  return text;
}

export function createAccounts(
  directory: string,
  host = accountHost(directory),
  planOpen = claudePlanOpen,
): Accounts {
  const codexHome = join(directory, 'codex');
  const claudeHome = join(directory, 'claude');
  const known = new Map<AccountProvider, AccountStatus>();
  const checking = new Map<AccountProvider, Promise<AccountStatus>>();
  const logins = new Map<AccountProvider, { stop(): void }>();
  const children = new Set<ChildProcess>();
  let turns = 0;

  const prepare = async () => {
    for (const path of [directory, codexHome, claudeHome]) {
      await mkdir(path, { recursive: true, mode: 0o700 });
      await chmod(path, 0o700);
    }
  };
  const track = (child: ChildProcessWithoutNullStreams) => {
    children.add(child);
    child.on('close', () => children.delete(child)).on('error', () => children.delete(child));
    return child;
  };
  const start: AccountHost['start'] = (provider, args) => track(host.start(provider, args));
  const marker = (provider: AccountProvider) => join(directory, provider + '-local');
  const chosen = (provider: AccountProvider) => existsSync(marker(provider));
  /** The person's own program, when it is signed in in a way Maxelle may use. */
  async function own(provider: AccountProvider, fresh = false) {
    const name = programNames[provider];
    const state = await host.programs?.inspect(name, fresh);
    const allowed =
      provider === 'codex-sdk' ? state?.signedIn : state?.billed || (planOpen && state?.plan);
    if (!state || !allowed) return undefined;
    const program = host.programs!.find(name);
    return program && { program, state };
  }
  async function status(provider: AccountProvider): Promise<AccountStatus> {
    if (chosen(provider)) {
      const found = await own(provider);
      if (!found)
        return { ...signedOut, error: programSignedOut[provider], program: 'used' as const };
      const plan = provider === 'codex-sdk' ? 'ChatGPT' : 'Claude plan';
      const label = found.state.plan ? plan : 'API account';
      return { state: 'signed-in', label: label + ' on this computer', error: '', program: 'used' };
    }
    const current = await check(provider);
    const found = current.state === 'signed-out' ? await own(provider) : undefined;
    if (!found) return current;
    // The window says who pays before the click.
    const label = provider === 'claude-sdk' && found.state.plan ? 'Claude plan' : current.label;
    return { ...current, label, program: 'found' };
  }
  /** The app-server of the person's Codex, which reads its own settings and sign-in. */
  async function ownRpc<T>(run: (rpc: Rpc) => Promise<T>): Promise<T> {
    const found = await own('codex-sdk');
    if (!found) throw new Error(programSignedOut['codex-sdk']);
    const { command, args, env } = found.program;
    const rpc = await openRpc(
      track(
        spawn(
          command,
          [...args, '-c', 'features.plugins=false', '-c', 'features.apps=false', 'app-server'],
          { stdio: 'pipe', windowsHide: true, env, cwd: directory },
        ),
      ),
    );
    try {
      return await run(rpc);
    } finally {
      rpc.close();
    }
  }
  const withRpc = async <T>(run: (rpc: Rpc) => Promise<T>): Promise<T> => {
    await prepare();
    const rpc = await openRpc(start('codex-sdk', ['app-server']));
    try {
      return await run(rpc);
    } finally {
      rpc.close();
    }
  };

  async function readCodex(rpc: Rpc): Promise<AccountStatus> {
    const reply = await rpc.request('account/read', {});
    const account = isRecord(reply) && isRecord(reply.account) ? reply.account : undefined;
    if (account?.type !== 'chatgpt') return signedOut;
    const plan = typeof account.planType === 'string' ? account.planType : '';
    const name = /^[a-z]{2,20}$/.test(plan) && plan !== 'unknown' ? ' ' + plan : '';
    return { state: 'signed-in', label: 'ChatGPT' + name, error: '' };
  }
  async function readClaude(): Promise<AccountStatus> {
    await prepare();
    let status: unknown;
    try {
      status = JSON.parse(
        await output(start('claude-sdk', ['auth', 'status', '--json']), requestLimit),
      );
    } catch {
      return signedOut;
    }
    if (!isRecord(status) || status.loggedIn !== true) return signedOut;
    // A plan is used only through the person's own Claude Code.
    if (status.authMethod === 'claude.ai')
      return {
        ...signedOut,
        error:
          'To use a Claude plan, install Claude Code on this computer and sign in there. Here you can sign in with Claude Console.',
      };
    return { state: 'signed-in', label: 'Claude Console', error: '' };
  }
  function check(provider: AccountProvider): Promise<AccountStatus> {
    const current = known.get(provider);
    if (current) return Promise.resolve(current);
    const pending = checking.get(provider);
    if (pending) return pending;
    const home = provider === 'codex-sdk' ? codexHome : claudeHome;
    const reading = (async () => {
      // Nobody signed in here yet, so there is no reason to start a CLI.
      if (!existsSync(home)) return signedOut;
      return provider === 'codex-sdk' ? withRpc(readCodex) : readClaude();
    })()
      .then((status) => {
        if (!known.has(provider)) known.set(provider, status);
        return known.get(provider) ?? status;
      })
      .catch(() => signedOut)
      .finally(() => checking.delete(provider));
    checking.set(provider, reading);
    return reading;
  }

  async function loginCodex(finish: (status: AccountStatus) => void) {
    await prepare();
    const rpc = await openRpc(start('codex-sdk', ['app-server']));
    logins.set('codex-sdk', { stop: () => rpc.close() });
    const completed = rpc.next('account/login/completed', loginLimit);
    completed.catch(() => {});
    try {
      const reply = await rpc.request('account/login/start', { type: 'chatgpt' });
      host.openUrl(trustedSignIn(isRecord(reply) ? reply.authUrl : undefined));
    } catch (error) {
      rpc.close();
      throw error;
    }
    completed
      .then((result) =>
        result.success === true ? readCodex(rpc) : { ...signedOut, error: failed },
      )
      .catch(() => ({ ...signedOut, error: failed }))
      .then(finish)
      .finally(() => rpc.close());
  }
  async function loginClaude(finish: (status: AccountStatus) => void) {
    await prepare();
    // The CLI opens the browser itself and finishes on a loopback callback.
    const child = start('claude-sdk', ['auth', 'login', '--console']);
    logins.set('claude-sdk', { stop: () => child.kill() });
    output(child, loginLimit)
      .then(readClaude)
      .then((status) =>
        status.state === 'signed-in' || status.error ? status : { ...signedOut, error: failed },
      )
      .catch(() => ({ ...signedOut, error: failed }))
      .then(finish);
  }

  return {
    async statuses() {
      const [codex, claude] = await Promise.all([status('codex-sdk'), status('claude-sdk')]);
      return { 'codex-sdk': codex, 'claude-sdk': claude };
    },
    async login(provider) {
      if (logins.has(provider)) return;
      await rm(marker(provider), { force: true });
      const token = { stop() {} };
      logins.set(provider, token);
      known.set(provider, { state: 'signing-in', label: '', error: '' });
      const finish = (status: AccountStatus) => {
        // A cancelled sign-in must not overwrite what happened after it.
        if (known.get(provider)?.state !== 'signing-in') return;
        logins.delete(provider);
        known.set(provider, status);
      };
      try {
        await (provider === 'codex-sdk' ? loginCodex(finish) : loginClaude(finish));
      } catch (error) {
        finish({ ...signedOut, error: failed });
        throw error;
      }
    },
    async cancel(provider) {
      const login = logins.get(provider);
      if (!login) return;
      logins.delete(provider);
      known.set(provider, signedOut);
      login.stop();
    },
    async use(provider) {
      await this.cancel(provider);
      if (!(await own(provider, true))) throw new Error(programSignedOut[provider]);
      await prepare();
      await writeFile(marker(provider), '', { mode: 0o600 });
    },
    async program(provider) {
      if (!chosen(provider)) return undefined;
      // A Claude Code login can change to a plan at any time, so it is asked before every turn.
      const found = await own(provider, provider === 'claude-sdk');
      if (!found) throw new Error(programSignedOut[provider]);
      return found.program;
    },
    async logout(provider) {
      await this.cancel(provider);
      // Only the choice is forgotten. The person stays signed in to their own program.
      if (chosen(provider)) return rm(marker(provider), { force: true });
      if (provider === 'codex-sdk') await withRpc((rpc) => rpc.request('account/logout', {}));
      else {
        await prepare();
        await output(start('claude-sdk', ['auth', 'logout']), requestLimit);
      }
      known.delete(provider);
      if ((await check(provider)).state === 'signed-in')
        throw new Error('Could not sign out. Try again.');
    },
    async limits() {
      const local = chosen('codex-sdk');
      if ((await status('codex-sdk')).state !== 'signed-in') return undefined;
      return (local ? ownRpc : withRpc)(async (rpc) =>
        decodeLimits(
          await rpc.request('account/rateLimits/read', { excludeResetCreditDetails: true }),
        ),
      );
    },
    async profile(provider) {
      if ((await check(provider)).state !== 'signed-in') return undefined;
      return provider === 'codex-sdk' ? codexHome : claudeHome;
    },
    async withCodex(run) {
      turns++;
      try {
        return await run(codexHome);
      } finally {
        if (--turns === 0) await forgetTurns(codexHome);
      }
    },
    codexRequest: (method, params) =>
      (chosen('codex-sdk') ? ownRpc : withRpc)((rpc) => rpc.request(method, params)),
    close() {
      for (const child of children) child.kill();
    },
  };
}

/** Conversations belong to the workspace, so the CLI must not keep a second copy. */
async function forgetTurns(home: string): Promise<void> {
  const keep = new Set([
    'auth.json',
    'auth.lock',
    'auth.json.lock',
    'config.toml',
    'installation_id',
  ]);
  const entries = await readdir(home).catch(() => []);
  await Promise.all(
    entries
      .filter((name) => !keep.has(name))
      .map((name) => rm(join(home, name), { recursive: true, force: true }).catch(() => {})),
  );
}
