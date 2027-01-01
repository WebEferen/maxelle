import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { ApiError } from '../integrations/errors.js';
import { searchFolders } from '../integrations/local.js';
import type { Vault } from '../integrations/vault.js';
import { git } from './git.js';
import type {
  CodeSetup,
  ProjectBoard,
  ProjectItem,
  ProjectRunInfo,
  RepoChoice,
} from './github-types.js';
import { findProgram } from './sandbox.js';

const vaultId = 'code-github';
const apiOrigin = 'https://api.github.com';
const loginPage = 'https://github.com/login/device';
const newMs = 30_000;

export const isRepo = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/.test(value) &&
  !/\/\.{1,2}$/.test(value);

interface Reply {
  status: number;
  etag: string;
  /** There is another page. */
  next: boolean;
  /** GitHub wants a pause. */
  limited: boolean;
  body: unknown;
}
interface Cached {
  board: ProjectBoard;
  etags: { issues: string; pulls: string; runs: string };
}
type Json = Record<string, unknown>;
type Core = Pick<CodeSetup, 'git' | 'gh' | 'brew'>;

export const object = (value: unknown): Json =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};
export const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : []);
export const text = (value: unknown, max = 400): string =>
  typeof value === 'string' ? value.slice(0, max) : '';
export const count = (value: unknown): number =>
  Number.isSafeInteger(value) ? (value as number) : 0;
export const login = (value: unknown): string => text(object(value).login, 100);

function reply(status: number, header: (name: string) => string, body: string): Reply {
  let parsed: unknown;
  if (status === 200 || status === 201)
    try {
      parsed = JSON.parse(body);
    } catch {
      throw unanswered();
    }
  return {
    status,
    etag: header('etag'),
    next: /rel="next"/.test(header('link')),
    limited: status === 429 || header('x-ratelimit-remaining') === '0' || !!header('retry-after'),
    body: parsed,
  };
}

const unanswered = () => new ApiError(502, 'GitHub did not answer. Try again in a moment.');

function failure({ status, limited }: Reply): ApiError {
  if (status === 401)
    return new ApiError(424, 'GitHub no longer accepts the sign-in. Connect it again.');
  if ((status === 403 || status === 429) && limited)
    return new ApiError(429, 'GitHub asks to wait a while before the next request.');
  if (status === 403) return new ApiError(403, 'GitHub does not allow this account to see it.');
  if (status === 404) return new ApiError(404, 'GitHub has nothing here for this account.');
  return unanswered();
}

export const runState = (status: unknown, conclusion: unknown): ProjectRunInfo['state'] => {
  if (status === 'in_progress') return 'running';
  if (['queued', 'waiting', 'pending', 'requested'].includes(String(status))) return 'waiting';
  if (conclusion === 'success') return 'passed';
  if (['failure', 'timed_out', 'startup_failure'].includes(String(conclusion))) return 'failed';
  return 'other';
};

/** Nothing of the app's own reaches gh or brew, and no token from the environment. */
function environment(folders: string[]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of [
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'USER',
    'LOGNAME',
    'SystemRoot',
    'WINDIR',
    'TMPDIR',
    'TMP',
    'TEMP',
    'LANG',
    'LC_ALL',
    'XDG_CONFIG_HOME',
    'XDG_RUNTIME_DIR',
    'DBUS_SESSION_BUS_ADDRESS',
    'GH_CONFIG_DIR',
  ]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  return {
    ...env,
    PATH: folders.join(delimiter),
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
  };
}

function stopTree(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    // The program leads its own group, so this reaches everything it started.
    if (process.platform === 'win32') child.kill();
    else process.kill(-child.pid, 'SIGKILL');
  } catch {
    /* Already gone. */
  }
}

export function createGitHub({
  dir,
  vault,
  fetch: send = fetch,
  programs = process.env.MAXELLE_PROGRAMS_DIR?.split(delimiter),
}: {
  dir: string;
  vault: Vault;
  fetch?: typeof fetch;
  /** Replaces every place where gh and brew are looked for. */
  programs?: string[];
}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const boards = join(dir, 'boards');
  const held = new Map<string, Cached>();
  const folders = () => programs ?? searchFolders();
  const find = (name: string) => findProgram(name, dir, folders());

  const run = (file: string, args: string[], input?: string) =>
    new Promise<{ ok: boolean; stdout: string; all: string }>((resolve) => {
      const child = execFile(
        file,
        args,
        {
          cwd: dir,
          env: environment(folders()),
          windowsHide: true,
          timeout: 20_000,
          maxBuffer: 32 * 1024 * 1024,
        },
        (error, stdout, stderr) => resolve({ ok: !error, stdout, all: stdout + stderr }),
      );
      if (input !== undefined) child.stdin?.on('error', () => {}).end(input);
    });

  async function readCore(): Promise<Core> {
    const version = (said: string) => /\d+(\.\d+){1,3}/.exec(said)?.[0] ?? '';
    // Without Apple's developer tools this one only opens a dialog that offers to install them.
    const stub =
      process.platform === 'darwin' && findProgram('git', dir, searchFolders()) === '/usr/bin/git';
    const found = stub
      ? undefined
      : await git(['--version'], { cwd: dir }).then(version, () => undefined);
    const program = find('gh');
    const gh = { found: !!program, version: '', account: '', plain: false };
    if (program) {
      gh.version = version((await run(program, ['--version'])).stdout);
      const { all } = await run(program, [
        'auth',
        'status',
        '--active',
        '--hostname',
        'github.com',
      ]);
      // A sign-in that could not be checked in time is still one.
      const signed =
        /(?:Logged in|Timeout trying to log in) to github\.com (?:account|as) (\S+) \(([^)]*)\)/.exec(
          all,
        );
      gh.account = signed?.[1] ?? '';
      gh.plain = !!signed && /hosts\.yml|[\\/]/.test(signed[2]);
    }
    return {
      git: { found: found !== undefined, version: found ?? '' },
      gh,
      brew: !!find('brew'),
    };
  }

  let known: { at: number; value: Promise<Core> } | undefined;
  function core(): Promise<Core> {
    if (!known || Date.now() - known.at > 5000) known = { at: Date.now(), value: readCore() };
    return known.value;
  }

  function kept(): { account: string; token: string } | undefined {
    const value = vault.get(vaultId, apiOrigin);
    return value ? (JSON.parse(value) as { account: string; token: string }) : undefined;
  }

  let installing: ChildProcess | undefined;
  let signIn: { child: ChildProcess; code: string } | undefined;
  let problem = '';

  async function setup(): Promise<CodeSetup> {
    const now = await core();
    const token = kept()?.account ?? '';
    return {
      ...now,
      token,
      using: now.gh.account ? 'gh' : token ? 'token' : '',
      installing: !!installing,
      ...(signIn?.code ? { login: { code: signIn.code, url: loginPage } } : {}),
      ...(problem ? { problem } : {}),
    };
  }

  function background(
    file: string,
    args: string[],
    limit: number,
    ended: (ok: boolean) => void,
    said?: (chunk: string) => void,
  ): ChildProcess {
    const child = spawn(file, args, {
      cwd: dir,
      env: environment(folders()),
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => stopTree(child), limit);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => said?.(chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => said?.(chunk));
    let done = false;
    const end = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      known = undefined;
      ended(ok);
    };
    child.on('error', () => end(false)).on('exit', (code) => end(code === 0));
    return child;
  }

  async function install(): Promise<CodeSetup> {
    if (installing || find('gh')) return setup();
    const brew = find('brew');
    if (!brew) throw new ApiError(424, 'Homebrew is not on this computer.');
    problem = '';
    const child = background(brew, ['install', 'gh'], 15 * 60_000, (ok) => {
      if (installing !== child) return;
      installing = undefined;
      if (!ok) problem = 'GitHub CLI could not be installed.';
    });
    installing = child;
    known = undefined;
    return setup();
  }

  async function startLogin(): Promise<CodeSetup> {
    const gh = find('gh');
    if (!gh) throw new ApiError(424, 'Install GitHub CLI first.');
    if (!signIn) {
      problem = '';
      let heard = '';
      let told = () => {};
      const waiting = new Promise<void>((resolve) => (told = resolve));
      const child = background(
        gh,
        ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web'],
        15 * 60_000,
        (ok) => {
          told();
          if (signIn?.child !== child) return;
          signIn = undefined;
          if (!ok) problem = 'The sign-in did not finish.';
        },
        (chunk) => {
          heard = (heard + chunk).slice(-4000);
          const code = /one-time code:?\s*([A-Z0-9]{4}-[A-Z0-9]{4})\b/i.exec(heard)?.[1];
          if (code && signIn?.child === child) {
            signIn.code = code;
            told();
          }
        },
      );
      signIn = { child, code: '' };
      const timer = setTimeout(() => told(), 8000);
      await waiting;
      clearTimeout(timer);
    }
    return setup();
  }

  async function stopJobs(): Promise<void> {
    const running = [installing, signIn?.child].filter((child) => child !== undefined);
    installing = undefined;
    signIn = undefined;
    problem = '';
    known = undefined;
    await Promise.all(
      running.map((child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const gone = new Promise((resolve) => child.once('exit', resolve));
        stopTree(child);
        return gone;
      }),
    );
  }

  /** `post` is the JSON of a write, which follows no redirect. */
  async function viaToken(
    path: string,
    token: string,
    etag = '',
    post?: string,
    method = 'POST',
  ): Promise<Reply> {
    let url = new URL(apiOrigin + path);
    for (let hop = 0; hop < 3; hop++) {
      let response: Response;
      let body: string;
      try {
        response = await send(url, {
          ...(post === undefined ? {} : { method, body: post }),
          redirect: 'manual',
          signal: AbortSignal.timeout(20_000),
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
            'User-Agent': 'Maxelle',
            'X-GitHub-Api-Version': '2022-11-28',
            ...(etag ? { 'If-None-Match': etag } : {}),
          },
        });
        body = await response.text();
      } catch {
        throw unanswered();
      }
      const location = response.headers.get('location');
      if (post !== undefined || ![301, 302, 307, 308].includes(response.status) || !location)
        return reply(response.status, (name) => response.headers.get(name) ?? '', body);
      url = new URL(location, url);
      // The token goes nowhere else.
      if (url.origin !== apiOrigin) break;
    }
    throw unanswered();
  }

  async function viaGh(path: string, etag = '', post?: string, method = 'POST'): Promise<Reply> {
    const program = find('gh');
    if (!program) throw unanswered();
    const { stdout } = await run(
      program,
      [
        'api',
        '--include',
        '--method',
        post === undefined ? 'GET' : method,
        '--hostname',
        'github.com',
        '-H',
        'Accept: application/vnd.github+json',
        ...(etag ? ['-H', `If-None-Match: ${etag}`] : []),
        ...(post === undefined ? [] : ['--input', '-']),
        path,
      ],
      post,
    );
    const end = /\r?\n\r?\n/.exec(stdout);
    const head = (end ? stdout.slice(0, end.index) : stdout).split(/\r?\n/);
    const status = Number(/^HTTP\/[\d.]+ (\d{3})/.exec(head[0])?.[1]);
    if (!status) throw unanswered();
    const headers = new Map(
      head.slice(1).map((line) => {
        const colon = line.indexOf(':');
        return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
      }),
    );
    return reply(
      status,
      (name) => headers.get(name) ?? '',
      end ? stdout.slice(end.index + end[0].length) : '',
    );
  }

  async function get(path: string, etag?: string, post?: string, method?: string): Promise<Reply> {
    if ((await core()).gh.account) return viaGh(path, etag, post, method);
    const token = kept()?.token;
    if (!token) throw new ApiError(424, 'Connect GitHub first.');
    return viaToken(path, token, etag, post, method);
  }

  async function read(path: string): Promise<unknown> {
    const answer = await get(path);
    if (answer.status !== 200) throw failure(answer);
    return answer.body;
  }

  async function forgetBoard(given: string): Promise<void> {
    const repo = given.toLowerCase();
    held.delete(repo);
    await rm(boardFile(repo), { force: true });
  }

  async function forgetBoards(): Promise<void> {
    held.clear();
    await rm(boards, { recursive: true, force: true });
  }

  async function addToken(value: string): Promise<CodeSetup> {
    const answer = await viaToken('/user', value);
    if (answer.status === 401) throw new ApiError(400, 'GitHub does not accept this token.');
    if (answer.status !== 200) throw failure(answer);
    const account = text(object(answer.body).login, 100);
    if (!account) throw unanswered();
    await forgetBoards();
    vault.set(vaultId, apiOrigin, JSON.stringify({ account, token: value }));
    return setup();
  }

  async function removeToken(): Promise<CodeSetup> {
    vault.delete(vaultId);
    await forgetBoards();
    return setup();
  }

  async function repos(): Promise<{ repos: RepoChoice[] }> {
    const found = list(await read('/user/repos?sort=pushed&per_page=100'));
    return {
      repos: found
        .filter((item) => isRepo(item.full_name))
        .map((item) => ({
          repo: item.full_name as string,
          private: item.private === true,
          about: text(item.description),
          pushedAt: text(item.pushed_at, 40),
        })),
    };
  }

  const boardFile = (repo: string) =>
    join(boards, createHash('sha256').update(repo).digest('hex').slice(0, 24) + '.json');

  async function cachedBoard(repo: string): Promise<Cached | undefined> {
    const inMemory = held.get(repo);
    if (inMemory) return inMemory;
    try {
      const found = JSON.parse(await readFile(boardFile(repo), 'utf8')) as Cached;
      if (!found.etags || !found.board.more || !Array.isArray(found.board.issues)) return;
      held.set(repo, found);
      return found;
    } catch {
      return;
    }
  }

  async function board(given: string, fresh: boolean): Promise<ProjectBoard> {
    const repo = given.toLowerCase();
    const before = await cachedBoard(repo);
    if (before && !fresh && Date.now() - Date.parse(before.board.at) < newMs) return before.board;
    try {
      const at = `/repos/${given}`;
      const [issues, pulls, runs] = await Promise.all([
        // Pull requests are in this list too, so more is asked for than is shown.
        get(`${at}/issues?state=open&per_page=100`, before?.etags.issues),
        get(`${at}/pulls?state=open&per_page=50`, before?.etags.pulls),
        get(`${at}/actions/runs?per_page=20`, before?.etags.runs),
      ]);
      /** Issues and Actions can be switched off, or hidden from a token. */
      const absent = (answer: Reply) => [403, 404, 410].includes(answer.status) && !answer.limited;
      if (pulls.status === 404)
        throw new ApiError(404, 'GitHub has no repository of this name for this account.');
      if (pulls.status !== 200 && !(pulls.status === 304 && before)) throw failure(pulls);
      for (const answer of [issues, runs])
        if (answer.status !== 200 && !(answer.status === 304 && before) && !absent(answer))
          throw failure(answer);
      const next: ProjectBoard = {
        issues: [],
        pulls: [],
        runs: [],
        more: { issues: false, pulls: false },
        at: new Date().toISOString(),
      };
      if (issues.status === 304 && before) {
        next.issues = before.board.issues;
        next.more.issues = before.board.more.issues;
      } else if (issues.status === 200) {
        const found = list(issues.body).filter((item) => !item.pull_request);
        next.more.issues = found.length > 50 || issues.next;
        next.issues = found.slice(0, 50).map((item) => ({
          number: count(item.number),
          title: text(item.title),
          author: login(item.user),
          labels: list(item.labels).map((label) => text(label.name, 100)),
          comments: count(item.comments),
          updatedAt: text(item.updated_at, 40),
        }));
      }
      if (pulls.status === 304 && before) {
        next.pulls = before.board.pulls;
        next.more.pulls = before.board.more.pulls;
      } else {
        next.more.pulls = pulls.next;
        next.pulls = list(pulls.body).map((item) => {
          const head = object(item.head);
          const base = object(item.base);
          return {
            number: count(item.number),
            title: text(item.title),
            author: login(item.user),
            draft: item.draft === true,
            branch: text(head.ref),
            base: text(base.ref),
            fork: object(head.repo).full_name !== object(base.repo).full_name,
            updatedAt: text(item.updated_at, 40),
          };
        });
      }
      if (runs.status === 304 && before) next.runs = before.board.runs;
      else if (runs.status === 200)
        next.runs = list(object(runs.body).workflow_runs).map((item) => ({
          id: count(item.id),
          name: text(item.name),
          branch: text(item.head_branch),
          state: runState(item.status, item.conclusion),
          updatedAt: text(item.updated_at, 40),
        }));
      const etag = (answer: Reply, last = '') =>
        answer.status === 304 ? answer.etag || last : answer.etag;
      const saved: Cached = {
        board: next,
        etags: {
          issues: etag(issues, before?.etags.issues),
          pulls: etag(pulls, before?.etags.pulls),
          runs: etag(runs, before?.etags.runs),
        },
      };
      held.set(repo, saved);
      await mkdir(boards, { recursive: true, mode: 0o700 });
      await writeFile(boardFile(repo) + '.new', JSON.stringify(saved), { mode: 0o600 });
      await rename(boardFile(repo) + '.new', boardFile(repo));
      return next;
    } catch (error) {
      if (!before) throw error;
      return {
        ...before.board,
        problem: error instanceof ApiError ? error.message : 'It could not be refreshed.',
      };
    }
  }

  async function item(repo: string, number: number): Promise<ProjectItem> {
    const at = `/repos/${repo}/issues/${number}`;
    const found = object(await read(at));
    const pull = found.pull_request ? object(found.pull_request) : undefined;
    const total = count(found.comments);
    // GitHub lists the comments of one issue oldest first only.
    const last = Math.ceil(total / 100);
    const page = async (n: number) => list(await read(`${at}/comments?per_page=100&page=${n}`));
    let comments = last ? await page(last) : [];
    if (comments.length < 30 && last > 1) comments = [...(await page(last - 1)), ...comments];
    return {
      kind: pull ? 'pull' : 'issue',
      number,
      title: text(found.title),
      author: login(found.user),
      state: pull?.merged_at ? 'merged' : text(found.state, 20),
      body: text(found.body, 20_000),
      comments: comments.slice(-30).map((comment) => ({
        author: login(comment.user),
        at: text(comment.created_at, 40),
        body: text(comment.body, 4000),
      })),
      cut: total > 30,
    };
  }

  /** What git needs to reach github.com, none of which is written into the clone. */
  async function cloneAccess(): Promise<{ args: string[]; env: Record<string, string> }> {
    const args = ['-c', 'credential.helper='];
    const program = (await core()).gh.account ? find('gh') : undefined;
    if (program) {
      // git runs this helper through a shell.
      const quoted = `'${program.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`;
      args.push('-c', `credential.https://github.com.helper=!${quoted} auth git-credential`);
      return { args, env: environment(folders()) };
    }
    const token = kept()?.token;
    const env: Record<string, string> = token
      ? {
          GIT_CONFIG_COUNT: '1',
          GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
          GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
        }
      : {};
    return { args, env };
  }

  return {
    setup,
    install,
    login: startLogin,
    async cancel(): Promise<CodeSetup> {
      await stopJobs();
      return setup();
    },
    addToken,
    removeToken,
    repos,
    board,
    item,
    read,
    /** The caller reads the status: what a refusal means depends on what was written. */
    write: (path: string, body: Record<string, unknown>, method = 'POST') =>
      get(path, undefined, JSON.stringify(body), method),
    /** The same as `read`, or undefined when this sign-in may not see it or it is switched off. */
    async glance(path: string): Promise<unknown> {
      const answer = await get(path);
      if (answer.status === 200) return answer.body;
      if ([403, 404, 410].includes(answer.status) && !answer.limited) return undefined;
      throw failure(answer);
    },
    forgetBoard,
    cloneAccess,
    close: stopJobs,
  };
}
