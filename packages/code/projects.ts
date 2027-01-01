import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { JsonObject } from '../integrations/contracts.js';
import { ApiError } from '../integrations/errors.js';
import type { Vault } from '../integrations/vault.js';
import type { FolderView } from './folders.js';
import { git } from './git.js';
import type { ProjectPlace } from './github-types.js';
import { createGitHub, isRepo } from './github.js';
import { Refused } from './paths.js';

export interface ProjectFolders {
  pick(path: string): Promise<string>;
  connect(room: string, path: string): Promise<FolderView>;
}

const githubRemote =
  /^(?:https:\/\/(?:[^@/]*@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/;

const invalid = () => new ApiError(400, 'Invalid request.');
const field = (body: JsonObject, name: string, max: number): string => {
  const value = body[name];
  if (typeof value !== 'string' || !value || value.length > max) throw invalid();
  return value;
};
const repoOf = (body: JsonObject): string => {
  if (!isRepo(body.repo)) throw invalid();
  return body.repo;
};

const safeName = (name: string): string =>
  name
    .replace(/[^\p{L}\p{M}\p{N} ._-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 60)
    .replace(/^[. ]+|[. ]+$/g, '') || 'Project';

/** A damaged file is moved aside, so it never keeps the runtime from starting. */
function read(file: string): [string, string][] {
  if (!existsSync(file)) return [];
  try {
    const found = Object.entries<unknown>(JSON.parse(readFileSync(file, 'utf8')).places);
    if (found.every(([, path]) => typeof path === 'string')) return found as [string, string][];
  } catch {
    /* Moved aside below. */
  }
  renameSync(file, `${file}.damaged-${Date.now()}`);
  return [];
}

export function createProjects({
  dir,
  folders,
  vault,
  fetch,
  programs,
  home = homedir(),
  remote = 'https://github.com/',
}: {
  dir: string;
  folders: ProjectFolders;
  vault: Vault;
  fetch?: typeof globalThis.fetch;
  programs?: string[];
  home?: string;
  /** Where repositories are cloned from. Tests give a folder. */
  remote?: string;
}) {
  const github = createGitHub({ dir, vault, fetch, programs });
  const file = join(dir, 'places.json');
  const places = new Map<string, string>(read(file));
  const save = () => {
    writeFileSync(file + '.new', JSON.stringify({ places: Object.fromEntries(places) }), {
      mode: 0o600,
    });
    renameSync(file + '.new', file);
  };
  const stop = new AbortController();
  const working = new Set<Promise<unknown>>();

  const isFolder = (path: string) =>
    stat(path).then(
      (found) => found.isDirectory(),
      () => false,
    );

  async function place(project: string, path: string): Promise<ProjectPlace> {
    const there = await isFolder(path);
    const ask = (...args: string[]) =>
      there
        ? git(args, { cwd: path }).then(
            (said) => said.trim(),
            () => '',
          )
        : Promise.resolve('');
    const url = await ask('config', '--get', 'remote.origin.url');
    const repo = githubRemote.exec(url)?.[1] ?? '';
    let branch = (await ask('symbolic-ref', '--short', 'refs/remotes/origin/HEAD')).replace(
      /^origin\//,
      '',
    );
    for (const name of ['main', 'master'])
      branch ||= (await ask('rev-parse', '--verify', '-q', `refs/heads/${name}`)) ? name : '';
    branch ||= await ask('symbolic-ref', '--short', 'HEAD');
    return { project, path, there, repo: isRepo(repo) ? repo : '', branch };
  }

  async function keep(project: string, path: string): Promise<ProjectPlace> {
    places.set(project, path);
    save();
    return place(project, path);
  }

  /** A folder of this name that did not exist, which goes again when `fill` fails. */
  async function made(name: string, fill: (path: string) => Promise<void>): Promise<string> {
    const root = join(home, 'Maxelle');
    await mkdir(root, { recursive: true });
    let path = join(root, name);
    for (let next = 2; ; next++) {
      try {
        await mkdir(path);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || next > 100) throw error;
        path = join(root, `${name} ${next}`);
      }
    }
    try {
      await fill(path);
    } catch (error) {
      await rm(path, { recursive: true, force: true, maxRetries: 10 });
      throw error;
    }
    return path;
  }

  async function create(body: JsonObject): Promise<ProjectPlace> {
    const project = field(body, 'project', 128);
    const name = safeName(field(body, 'name', 100));
    const path = await made(name, async (path) => {
      await git(['init', '-q', '-b', 'main', '--template='], { cwd: path });
      await writeFile(join(path, 'README.md'), `# ${name}\n`);
    }).catch(() => {
      throw new ApiError(500, 'The folder could not be made.');
    });
    return keep(project, path);
  }

  async function clone(body: JsonObject): Promise<ProjectPlace> {
    const project = field(body, 'project', 128);
    const repo = repoOf(body);
    const access = await github.cloneAccess();
    const protocol = remote.startsWith('https:') ? 'https' : 'file';
    const path = await made(safeName(repo.split('/')[1]), async (path) => {
      await git(
        [
          ...access.args,
          '-c',
          `protocol.${protocol}.allow=always`,
          'clone',
          '--quiet',
          '--template=',
          '--',
          `${remote}${repo}.git`,
          path,
        ],
        // Nobody's settings: they could send the address elsewhere or run a program.
        {
          cwd: path,
          own: true,
          extra: access.env,
          timeout: 10 * 60_000,
          signal: stop.signal,
        },
      );
    }).catch(() => {
      // What git says can name the address and more, so it is not passed on.
      throw new ApiError(502, 'The repository could not be copied to this computer.');
    });
    return keep(project, path);
  }

  async function attach(body: JsonObject): Promise<ProjectPlace> {
    const project = field(body, 'project', 128);
    const chosen = await folders.pick(field(body, 'path', 1024));
    const top = await git(['rev-parse', '--show-toplevel'], { cwd: chosen }).then(
      (said) => said.trim(),
      () => {
        throw new ApiError(400, 'This folder is not a Git repository.');
      },
    );
    return keep(project, await folders.pick(top));
  }

  async function session(body: JsonObject): Promise<FolderView> {
    const path = places.get(field(body, 'project', 128));
    const room = field(body, 'room', 128);
    if (!path) throw new ApiError(404, 'This project has no folder on this computer.');
    if (!(await isFolder(path)))
      throw new ApiError(404, 'The folder of this project was moved or deleted.');
    return folders.connect(room, path);
  }

  const steps: Record<string, [fields: string[], run: (body: JsonObject) => unknown]> = {
    setup: [[], () => github.setup()],
    install: [[], () => github.install()],
    login: [[], () => github.login()],
    cancel: [[], () => github.cancel()],
    token: [
      ['value'],
      (body) => {
        const value = field(body, 'value', 255).trim();
        if (!/^[\x21-\x7e]+$/.test(value)) throw invalid();
        return github.addToken(value);
      },
    ],
    'token-remove': [[], () => github.removeToken()],
    repos: [[], () => github.repos()],
    create: [['project', 'name'], create],
    clone: [['project', 'repo'], clone],
    folder: [['project', 'path'], attach],
    places: [
      [],
      async () => ({
        places: await Promise.all([...places].map(([project, path]) => place(project, path))),
      }),
    ],
    forget: [
      ['project'],
      (body) => {
        places.delete(field(body, 'project', 128));
        save();
        return { ok: true };
      },
    ],
    board: [
      ['project', 'repo', 'fresh'],
      (body) => {
        field(body, 'project', 128);
        if (body.fresh !== undefined && typeof body.fresh !== 'boolean') throw invalid();
        return github.board(repoOf(body), body.fresh === true);
      },
    ],
    item: [
      ['repo', 'number'],
      (body) => {
        const number = body.number;
        if (typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > 1e9)
          throw invalid();
        return github.item(repoOf(body), number);
      },
    ],
    session: [['project', 'room'], session],
  };

  return {
    async act(name: string, body: JsonObject): Promise<unknown> {
      if (stop.signal.aborted) throw new ApiError(503, 'Maxelle is closing.');
      if (!Object.hasOwn(steps, name)) throw new ApiError(404, 'Unknown step.');
      const [fields, run] = steps[name];
      if (Object.keys(body).some((key) => !fields.includes(key))) throw invalid();
      const result = Promise.resolve().then(() => run(body));
      working.add(result);
      try {
        return await result;
      } catch (error) {
        if (error instanceof ApiError) throw error;
        if (error instanceof Refused) throw new ApiError(400, error.message);
        throw new ApiError(500, 'This did not work. Try again.');
      } finally {
        working.delete(result);
      }
    },
    async close(): Promise<void> {
      stop.abort();
      await github.close();
      await Promise.allSettled([...working]);
    },
  };
}
