import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { appendFile, lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { diffLines } from '../core/diff.js';
import type { JsonObject } from '../integrations/contracts.js';
import { ApiError } from '../integrations/errors.js';
import { cloneFolder, packageFolders, shownDiff, skipped } from './copy.js';
import type { FolderView } from './folders.js';
import { git } from './git.js';
import type { ProjectPlace, SessionWork, WorkFile, WorkReview } from './github-types.js';
import { decodeReview, maxDiff, reviewRules } from './review.js';
import type { createGitHub } from './github.js';
import { realWithin, Refused } from './paths.js';
import type { ProjectFolders } from './projects.js';
import type { CodeDiff } from './types.js';

type Pull = NonNullable<SessionWork['pull']>;
interface Session {
  project: string;
  repo: string;
  base: string;
  /** The commit the work began from. */
  begin: string;
  path: string;
  /** The person's own folder. Only read. */
  source: string;
  branch?: string;
  /** The commit GitHub has on the branch, and its tree. */
  head?: string;
  sent?: string;
  /** Saved before a push, so a push whose answer was lost is not made again. */
  next?: { commit: string; tree: string };
  pull?: Pull;
  used?: SessionWork['used'];
  review?: WorkReview & { stamp: string };
}
export interface Publication {
  title: string;
  body: string;
  draft: boolean;
  stamp: string;
  risks: boolean;
}
interface Change extends WorkFile {
  link: { before: boolean; after: boolean };
}

const maxFiles = 500;
const maxText = 1024 * 1024;
const longest = 10 * 60_000;
const pullFresh = 30_000;

/** Keys that are known by how they look. */
export const keyShapes = [
  /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bsk-(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{20,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
];
const named = '(?:password|passwd|secret|token|api[_-]?key|(?:secret|access)[_-]?key)["\']?';
const assigned = [
  new RegExp(`${named}\\s*[:=]\\s*(["'\`])([^"'\`\\s]{8,})\\1`, 'gi'),
  // Without quotes, as in YAML: only a word with letters and digits that ends the line.
  new RegExp(
    `${named}\\s*[:=](\\s*)((?=[^\\s]*\\d)(?=[^\\s]*[A-Za-z])[^\\s"'\`(){}\\[\\]<>$.;,]{8,})\\s*$`,
    'gi',
  ),
];
const placeholder =
  /example|placeholder|change[-_]?me|your[-_]|dummy|redacted|\$\{|\{\{|^<.*>$|^(.)\1+$/i;

const hasSecret = (line: string): boolean =>
  keyShapes.some((shape) => shape.test(line)) ||
  assigned.some((shape) => [...line.matchAll(shape)].some((found) => !placeholder.test(found[2])));

const slug = (title: string): string =>
  title
    .toLowerCase()
    .replaceAll('ł', 'l')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-+|-+$/g, '') || 'changes';

const object = (value: unknown): JsonObject =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {};

function pullOf(value: unknown): Pull {
  const found = object(value);
  const number = found.number;
  const url = found.html_url;
  if (!Number.isSafeInteger(number) || typeof url !== 'string')
    throw new ApiError(502, 'GitHub did not answer. Try again in a moment.');
  return {
    number: number as number,
    url: url.startsWith('https://github.com/') ? url.slice(0, 400) : '',
    state: found.merged_at
      ? 'merged'
      : found.state === 'closed'
        ? 'closed'
        : found.draft === true
          ? 'draft'
          : 'open',
  };
}

const over = (pull: Pull) => pull.state === 'merged' || pull.state === 'closed';
const finished = () =>
  new ApiError(
    409,
    'This pull request was already merged or closed. Start a new conversation for more changes.',
  );

/** A damaged file is moved aside, so it never keeps the runtime from starting. */
function read(file: string): [string, Session][] {
  if (!existsSync(file)) return [];
  try {
    const found = Object.entries<Session>(JSON.parse(readFileSync(file, 'utf8')).sessions);
    const fields = ['project', 'repo', 'base', 'begin', 'path', 'source'] as const;
    if (found.every(([, s]) => fields.every((name) => typeof s?.[name] === 'string'))) return found;
  } catch {
    /* Moved aside below. */
  }
  renameSync(file, `${file}.damaged-${Date.now()}`);
  return [];
}

export function createSessions({
  dir,
  folders,
  github,
  remote,
  signal,
}: {
  dir: string;
  folders: ProjectFolders;
  github: ReturnType<typeof createGitHub>;
  remote: string;
  signal: AbortSignal;
}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'sessions.json');
  const sessions = new Map<string, Session>(read(file));
  const save = () => {
    writeFileSync(file + '.new', JSON.stringify({ sessions: Object.fromEntries(sessions) }), {
      mode: 0o600,
    });
    renameSync(file + '.new', file);
  };
  const holder = (room: string) =>
    join(dir, 'sessions', createHash('sha256').update(room).digest('hex').slice(0, 24));

  const queues = new Map<string, Promise<unknown>>();
  const inTurn = <T>(room: string, work: () => Promise<T>): Promise<T> => {
    const next = (queues.get(room) ?? Promise.resolve()).then(work);
    queues.set(
      room,
      next.catch(() => {}),
    );
    return next;
  };

  const protocol = remote.startsWith('https:') ? 'https' : 'file';
  const urlOf = (repo: string) => `${remote}${repo}.git`;
  const local = (cwd: string, args: string[], extra: Record<string, string> = {}) =>
    git(args, { cwd, own: true, extra, signal });
  /** Talks to GitHub: the app's own settings only, so nothing sends the sign-in elsewhere. */
  async function online(cwd: string, args: string[]): Promise<string> {
    const access = await github.cloneAccess();
    return git([...access.args, '-c', `protocol.${protocol}.allow=always`, ...args], {
      cwd,
      own: true,
      extra: access.env,
      timeout: longest,
      signal,
    });
  }

  async function checkout(room: string, source: string, repo: string, base: string, name: string) {
    const root = holder(room);
    await rm(root, { recursive: true, force: true, maxRetries: 10 });
    await mkdir(root, { recursive: true, mode: 0o700 });
    const path = join(await realpath(root), name);
    const fromFolder = ['-c', 'protocol.file.allow=always'];
    // Through the transport, so no object is shared or linked with the person's repository.
    await git(
      [
        ...fromFolder,
        'clone',
        '--quiet',
        '--no-local',
        '--no-checkout',
        '--template=',
        '--',
        source,
        path,
      ],
      { cwd: root, own: true, timeout: longest, signal },
    );
    await local(path, ['remote', 'set-url', 'origin', urlOf(repo)]);
    const tracking = `refs/remotes/origin/${base}`;
    try {
      await online(path, [
        'fetch',
        '--quiet',
        '--no-tags',
        urlOf(repo),
        `+refs/heads/${base}:${tracking}`,
      ]);
    } catch {
      await local(path, [
        ...fromFolder,
        'fetch',
        '--quiet',
        '--no-tags',
        source,
        `+${tracking}:${tracking}`,
      ]).catch(() => {
        throw new ApiError(502, `The branch ${base} could not be read from GitHub.`);
      });
    }
    const begin = (await local(path, ['rev-parse', '--verify', `${tracking}^{commit}`])).trim();
    await local(path, ['checkout', '--quiet', '--detach', begin]);
    await mkdir(join(path, '.git', 'info'), { recursive: true });
    await appendFile(join(path, '.git', 'info', 'exclude'), 'node_modules\n');
    for (const folder of await packageFolders(source)) {
      const to = join(path, folder);
      // A link in the branch could lead the copy out of the checkout.
      const inside = await realWithin(path, dirname(to)).then(
        (found) => found === dirname(to),
        () => false,
      );
      if (inside && !existsSync(to)) await cloneFolder(join(source, folder), to).catch(() => {});
    }
    return { path, begin };
  }

  async function remove(room: string): Promise<void> {
    if (sessions.delete(room)) save();
    checked.delete(room);
    await rm(holder(room), { recursive: true, force: true, maxRetries: 10 });
  }

  const view = (room: string) => folders.act('state', { room }) as Promise<FolderView>;

  const ending = new Set<string>();
  folders.onLeave(async (room, path) => {
    // `end` removes it itself, and holds the turn while the folder is taken.
    // `open` also holds the turn while it connects a folder, and then there is no session.
    if (ending.has(room) || sessions.get(room)?.path !== path) return;
    await inTurn(room, async () => {
      if (sessions.get(room)?.path === path) await remove(room);
    });
  });

  const unused = { replies: 0, seconds: 0, tokens: 0 };
  folders.onSpent((room, seconds, tokens) => {
    const session = sessions.get(room);
    if (!session) return;
    const used = session.used ?? unused;
    session.used = {
      replies: used.replies + 1,
      seconds: used.seconds + seconds,
      tokens: used.tokens + tokens,
    };
    save();
  });

  const end = (room: string) =>
    inTurn(room, async () => {
      ending.add(room);
      try {
        await folders.act('remove', { room });
        await remove(room);
      } finally {
        ending.delete(room);
      }
      return { ok: true };
    });

  function open(
    project: string,
    room: string,
    lookup: () => Promise<ProjectPlace & { name: string }>,
  ): Promise<FolderView> {
    return inTurn(room, async () => {
      const held = sessions.get(room);
      if (held) {
        if (held.project !== project)
          throw new ApiError(409, 'This conversation belongs to another project.');
        if (existsSync(join(held.path, '.git'))) {
          if (folders.at(room) === undefined)
            return folders.connectSession(room, held.path, held.source);
          return view(room);
        }
        await remove(room);
      }
      const { path: source, repo, branch: base, name } = await lookup();
      if (!repo) return folders.connect(room, source);
      // Connected before sessions had a checkout of their own, or by the person.
      if (folders.at(room) !== undefined) return view(room);
      if (!base) throw new ApiError(409, 'The main branch of this project is not known.');
      let made: { path: string; begin: string };
      try {
        made = await checkout(room, source, repo, base, name);
      } catch (error) {
        await rm(holder(room), { recursive: true, force: true, maxRetries: 10 });
        if (error instanceof ApiError) throw error;
        throw new ApiError(500, 'The copy of the project could not be made.');
      }
      sessions.set(room, { project, repo, base, source, ...made });
      save();
      return folders.connectSession(room, made.path, source);
    });
  }

  /** The tree that would be sent, built in an index of its own so nothing is staged. */
  async function snapshot(session: Session): Promise<string> {
    const temp = await mkdtemp(join(tmpdir(), 'maxelle-index-'));
    const env = { GIT_INDEX_FILE: join(temp, 'index') };
    const run = (args: string[]) => local(session.path, ['--literal-pathspecs', ...args], env);
    try {
      await run(['read-tree', session.begin]);
      await run(['update-index', '-q', '--refresh']);
      const found = await run(['ls-files', '-z', '-m', '-d', '-o', '--exclude-standard']);
      const root = await realpath(session.path);
      const gone: string[] = [];
      const there: string[] = [];
      for (const path of new Set(found.split('\0'))) {
        if (!path || path.endsWith('/') || skipped(path)) continue;
        const full = join(root, path);
        const entry = await lstat(full).catch(() => null);
        // A folder above that became a link means the file itself is no longer there.
        const moved =
          entry && (await realpath(dirname(full)).catch(() => '')) !== resolve(root, dirname(path));
        if (!entry || moved) gone.push(path);
        else if (!entry.isDirectory()) there.push(path);
      }
      for (const [how, paths] of [
        [['--force-remove'], gone],
        [['--add', '--replace'], there],
      ] as const)
        for (let at = 0; at < paths.length; at += 100)
          await run(['update-index', ...how, '--', ...paths.slice(at, at + 100)]);
      return (await run(['write-tree'])).trim();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }

  const scanned = new Map<string, boolean>();
  async function secretIn(session: Session, tree: string, path: string, key: string) {
    let found = scanned.get(key);
    if (found === undefined) {
      found = await local(session.path, [
        '--literal-pathspecs',
        'diff-tree',
        '-r',
        '-p',
        '--text',
        '--no-renames',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '-U0',
        session.begin,
        tree,
        '--',
        path,
      ]).then(
        (patch) => {
          const lines = patch.replaceAll('\0', '').split('\n');
          const first = lines.findIndex((line) => line.startsWith('@@'));
          return (
            first >= 0 && lines.slice(first).some((l) => l[0] === '+' && hasSecret(l.slice(1)))
          );
        },
        // Too large to look through, so the person is asked.
        () => true,
      );
      if (scanned.size > 5000) scanned.clear();
      scanned.set(key, found);
    }
    return found;
  }

  async function changes(session: Session) {
    const tree = await snapshot(session);
    const compare = (how: string) =>
      local(session.path, ['diff-tree', '-r', '-z', '--no-renames', how, session.begin, tree]);
    const counts = new Map(
      (await compare('--numstat'))
        .split('\0')
        .filter(Boolean)
        .map((line) => {
          const [added, removed, ...path] = line.split('\t');
          return [path.join('\t'), { added, removed }];
        }),
    );
    const raw = (await compare('--raw')).split('\0');
    const total = Math.floor(raw.length / 2);
    const files: Change[] = [];
    for (let at = 0; at + 1 < raw.length && files.length < maxFiles; at += 2) {
      const [from, to, before, after, status] = raw[at].slice(1).split(' ');
      const path = raw[at + 1];
      const count = counts.get(path);
      files.push({
        path,
        kind: status === 'A' ? 'added' : status === 'D' ? 'deleted' : 'modified',
        added: Number(count?.added) || 0,
        removed: Number(count?.removed) || 0,
        binary: count?.added === '-',
        secret: status !== 'D' && (await secretIn(session, tree, path, before + after)),
        workflow: /^\.github(?:\/(?:workflows|actions)(?:\/|$)|$)/i.test(path),
        link: { before: from === '120000', after: to === '120000' },
      });
    }
    return { tree, files, total };
  }

  function sessionOf(room: string, project?: string): Session {
    const found = sessions.get(room);
    if (!found || (project !== undefined && found.project !== project))
      throw new ApiError(409, 'This conversation works in your own folder.');
    return found;
  }

  const checked = new Map<string, number>();
  async function refresh(room: string, session: Session): Promise<void> {
    if (!session.pull || Date.now() - (checked.get(room) ?? 0) < pullFresh) return;
    checked.set(room, Date.now());
    try {
      session.pull = pullOf(
        await github.read(`/repos/${session.repo}/pulls/${session.pull.number}`),
      );
      save();
    } catch {
      /* The last known state stays. */
    }
  }

  async function report(room: string, session: Session): Promise<SessionWork> {
    await refresh(room, session);
    const { tree, files } = await changes(session);
    const { stamp, ...review } = session.review ?? { stamp: '' };
    return {
      separate: true,
      base: session.base,
      branch: session.head ? session.branch! : '',
      files: files.map(({ link: _link, ...file }) => file),
      stamp: tree,
      unsent: session.sent ? !(session.sent === tree && session.pull) : files.length > 0,
      used: session.used ?? unused,
      ...(stamp === tree ? { review: review as WorkReview } : {}),
      proposal: folders.proposal(room) ?? { title: '', body: '' },
      ...(session.pull ? { pull: session.pull } : {}),
    };
  }

  const work = (project: string, room: string): Promise<SessionWork> =>
    inTurn(room, async () => {
      if (!sessions.has(room))
        return {
          separate: false,
          base: '',
          branch: '',
          files: [],
          stamp: '',
          unsent: false,
          used: unused,
          proposal: { title: '', body: '' },
        };
      return report(room, sessionOf(room, project));
    });

  const diff = (room: string, value: string): Promise<CodeDiff> =>
    inTurn(room, async () => {
      const session = sessionOf(room);
      const unknown = () => new Refused('This file is not part of the changes.');
      if (skipped(value) || isAbsolute(value) || value.includes('\\')) throw unknown();
      const { tree, files } = await changes(session);
      const found = files.find((entry) => entry.path === value);
      if (!found) throw unknown();
      const text = async (at: string, link: boolean) => {
        const name = `${at}:${value}`;
        const size = Number(await local(session.path, ['cat-file', '-s', name]));
        if (size > maxText) return { text: '', binary: true };
        const data = await local(session.path, ['cat-file', 'blob', name]);
        if (link) return { text: 'Link to ' + data, binary: false };
        return data.slice(0, 8000).includes('\0')
          ? { text: '', binary: true }
          : { text: data, binary: false };
      };
      const none = { text: '', binary: false };
      const before = found.kind === 'added' ? none : await text(session.begin, found.link.before);
      const after = found.kind === 'deleted' ? none : await text(tree, found.link.after);
      const binary = before.binary || after.binary;
      return shownDiff(value, binary, binary ? [] : diffLines(before.text, after.text));
    });

  /** Another agent reads the changes. It gets the diff only, and no tools. */
  async function review(
    project: string,
    room: string,
    { by, stamp, input }: { by: string; stamp: string; input: JsonObject },
  ): Promise<SessionWork> {
    const session = sessionOf(room, project);
    const seen = await inTurn(room, async () => {
      const { tree, files, total } = await changes(session);
      if (tree !== stamp)
        throw new ApiError(409, 'The changes are different now. Look at them again.');
      const shown: string[] = [];
      let size = 0;
      let unread = total - files.length;
      for (const { path, binary, secret } of files) {
        const text =
          binary || secret || size >= maxDiff
            ? ''
            : await local(session.path, [
                '--literal-pathspecs',
                'diff-tree',
                '-p',
                '-r',
                '--no-renames',
                '--no-ext-diff',
                '--no-textconv',
                session.begin,
                tree,
                '--',
                path,
              ]);
        const bytes = Buffer.byteLength(text);
        if (!text || size + bytes > maxDiff) unread++;
        else {
          shown.push(text);
          size += bytes;
        }
      }
      return { files, unread, diff: shown.join('') };
    });
    if (!seen.diff) throw new ApiError(400, 'There is nothing here that an agent could read.');
    const { title, body } = folders.proposal(room) ?? { title: '', body: '' };
    const { text } = await folders.ask(room, {
      ...input,
      messages: [
        { role: 'system', content: reviewRules },
        {
          role: 'user',
          content:
            JSON.stringify({ title, description: body, filesNotShown: seen.unread }) +
            `\n\n${seen.diff}`,
        },
      ],
    });
    const read = decodeReview(text, seen.files);
    if (!read) throw new ApiError(502, 'The answer could not be read. Try again.');
    return inTurn(room, async () => {
      // The conversation may have been deleted while the agent was reading.
      if (sessions.get(room) !== session) throw new ApiError(409, 'This work is gone.');
      session.review = { by, findings: read.findings, unread: seen.unread, stamp };
      save();
      return report(room, session);
    });
  }

  async function identity(session: Session): Promise<{ name: string; email: string }> {
    const configured = (key: string) =>
      git(['config', '--local', '--includes', '--get', key], { cwd: session.source }).then(
        (said) => said.trim(),
        () => '',
      );
    const name = await configured('user.name');
    const email = await configured('user.email');
    if (name && email) return { name, email };
    const user = object(await github.read('/user'));
    if (typeof user.login !== 'string' || !Number.isSafeInteger(user.id))
      throw new ApiError(502, 'GitHub did not say who is signed in. Try again.');
    return {
      name: name || user.login,
      email: email || `${user.id as number}+${user.login}@users.noreply.github.com`,
    };
  }

  /** The commit a branch has on GitHub. Empty when there is no such branch. */
  async function remoteHead(session: Session, branch: string): Promise<string> {
    const said = await online(session.path, [
      'ls-remote',
      urlOf(session.repo),
      `refs/heads/${branch}`,
    ]).catch(() => {
      throw new ApiError(502, 'GitHub could not be reached. Try again in a moment.');
    });
    return said.split('\t')[0].trim();
  }

  function arrived(session: Session): void {
    session.head = session.next!.commit;
    session.sent = session.next!.tree;
    delete session.next;
    save();
  }

  async function push(session: Session, tree: string, title: string): Promise<void> {
    let { branch } = session;
    if (!session.head) {
      branch = '';
      for (let tries = 0; !branch && tries < 5; tries++) {
        const name = `maxelle/${slug(title)}-${randomBytes(2).toString('hex')}`;
        if (name !== session.base && !(await remoteHead(session, name))) branch = name;
      }
      if (!branch) throw new ApiError(502, 'No free branch name was found. Try again.');
    }
    const author = await identity(session);
    const commit = (
      await local(
        session.path,
        ['commit-tree', tree, '-p', session.head ?? session.begin, '-m', title],
        {
          GIT_AUTHOR_NAME: author.name,
          GIT_AUTHOR_EMAIL: author.email,
          GIT_COMMITTER_NAME: author.name,
          GIT_COMMITTER_EMAIL: author.email,
        },
      )
    ).trim();
    session.branch = branch;
    session.next = { commit, tree };
    save();
    await local(session.path, ['update-ref', 'refs/maxelle/sent', commit]);
    try {
      await online(session.path, [
        'push',
        '--quiet',
        '--no-verify',
        urlOf(session.repo),
        `${commit}:refs/heads/${branch}`,
      ]);
    } catch (error) {
      // What git says can name addresses and more, so only its kind is read.
      const said = error instanceof Error ? error.message : '';
      if (
        /returned error: 403|Permission to \S+ denied|Write access to repository not granted/i.test(
          said,
        )
      )
        throw new ApiError(403, 'This account may not write to this repository.');
      if (/without [`'"]?workflows?[`'"]? (?:scope|permission)/i.test(said))
        throw new ApiError(
          403,
          'This sign-in may not change GitHub Actions. Run “gh auth refresh -s workflow” in a terminal, or use a token that may write workflows, then send again.',
        );
      const there = await remoteHead(session, branch!);
      if (session.head && there !== session.head && there !== commit)
        throw new ApiError(409, 'The branch on GitHub has other changes now, so nothing was sent.');
      if (there !== commit) throw new ApiError(502, 'The changes could not be sent to GitHub.');
    }
    arrived(session);
  }

  async function openPull(room: string, session: Session, send: Publication): Promise<void> {
    const pulls = `/repos/${session.repo}/pulls`;
    const head = `${session.repo.split('/')[0]}:${session.branch}`;
    const found = await github.read(`${pulls}?head=${encodeURIComponent(head)}&state=all`);
    const all = Array.isArray(found) ? found.map(pullOf) : [];
    const old = all.find((pull) => !over(pull)) ?? all[0];
    if (old) {
      session.pull = old;
      save();
      if (over(old)) throw finished();
      return;
    }
    const answer = await github.write(pulls, {
      title: send.title,
      body: send.body,
      draft: send.draft,
      head: session.branch,
      base: session.base,
    });
    if (answer.status !== 201) {
      const why =
        answer.status === 403 || answer.status === 404
          ? 'This account may not open a pull request in this repository.'
          : answer.status === 422 && send.draft
            ? 'GitHub did not accept a draft here. Try again without draft.'
            : 'GitHub did not open the pull request. Try again.';
      throw new ApiError(502, `Your changes are on the branch ${session.branch}. ${why}`);
    }
    session.pull = pullOf(answer.body);
    checked.set(room, Date.now());
    save();
  }

  const publish = (project: string, room: string, send: Publication): Promise<SessionWork> =>
    inTurn(room, async () => {
      const session = sessionOf(room, project);
      if ((await view(room)).run)
        throw new ApiError(409, 'A reply is still being written here. Wait for it to end.');
      const { tree, files, total } = await changes(session);
      if (tree !== send.stamp)
        throw new ApiError(409, 'The changes are different now. Look at them again.');
      if (session.pull) {
        session.pull = pullOf(
          await github.read(`/repos/${session.repo}/pulls/${session.pull.number}`),
        );
        save();
        if (over(session.pull)) throw finished();
      }
      if (session.next && (await remoteHead(session, session.branch!)) === session.next.commit)
        arrived(session);
      if (session.sent ? session.sent === tree && session.pull : !files.length)
        throw new ApiError(400, 'There is nothing new to send.');
      if (total > maxFiles)
        throw new ApiError(400, 'Too many files changed to send at once. At most 500.');
      const risky = files.filter((entry) => entry.secret || entry.workflow).map((e) => e.path);
      if (risky.length && !send.risks) {
        const more = risky.length > 5 ? ` and ${risky.length - 5} more` : '';
        throw new ApiError(
          400,
          `Check these files first, they may hold secrets or change what GitHub runs: ${risky.slice(0, 5).join(', ')}${more}.`,
        );
      }
      if (!(await github.setup()).using) throw new ApiError(424, 'Connect GitHub first.');
      if (session.sent !== tree) await push(session, tree, send.title);
      if (!session.pull) await openPull(room, session, send);
      await github.forgetBoard(session.repo);
      return report(room, session);
    });

  return {
    open,
    work,
    diff,
    publish,
    review,
    end,
    /** The conversation that made this pull request. */
    made: (repo: string, number: number): string =>
      [...sessions].find(
        ([, session]) =>
          session.pull?.number === number && session.repo.toLowerCase() === repo.toLowerCase(),
      )?.[0] ?? '',
    async forget(project: string): Promise<void> {
      for (const [room, session] of [...sessions]) if (session.project === project) await end(room);
    },
  };
}
