// Code in the cloud computer. The copy on this computer stays the one that is read, reviewed and
// accepted. The cloud computer gets what a command needs and gives back what the command changed.
import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isObject, type JsonObject } from '../integrations/contracts.js';
import { isRepository, skipped, sourceFiles, type Copy } from './copy.js';
import { cleanPath, isSecretPath, realWithin, Refused } from './paths.js';
import type { Supervised } from './processes.js';
import type { CodeCloudOutline } from './types.js';

/** The cloud computer as Code needs it. */
export interface CodeCloud {
  /** Starts the computer when it is off and opens the socket for Code. */
  socket(): Promise<WebSocket>;
  /** Keeps its hours running while something is under way. */
  hold(): () => void;
  view(): { state: 'off' | 'starting' | 'on'; secondsLeft: number };
}

export const cloudLimits = { file: 5 * 1024 * 1024, total: 100 * 1024 * 1024, files: 20_000 };
const chunk = 120_000;
const answerMs = 60_000;
const gone = 'The cloud computer was turned off.';
const hashOf = (data: Buffer) => createHash('sha256').update(data).digest('hex');

export interface Remote {
  exists: boolean;
  /** What the app wrote there after the last complete exchange, as far as it is still there. */
  stamp: string;
  /** How many files had to be read for this listing. */
  hashed: number;
  files: Map<string, { hash: string; size: number; exec: boolean }>;
  links: Set<string>;
}
export interface CloudLink {
  network: boolean;
  readonly closed: boolean;
  /** `enter` picks which of the folders found there are opened too. */
  list(chat: string, enter?: (folders: string[]) => Promise<string[]>): Promise<Remote>;
  put(chat: string, path: string, data: Buffer, exec: boolean): Promise<void>;
  delete(chat: string, path: string): Promise<void>;
  get(chat: string, path: string, size: number): Promise<Buffer>;
  remove(chat: string): Promise<void>;
  mark(chat: string, stamp: string): Promise<void>;
  run(
    chat: string,
    command: { argv: string[]; network: boolean; ci: boolean },
    output: (text: string) => void,
  ): Supervised;
  close(): void;
}

/** Everything that arrives here comes from the cloud computer and is checked before use. */
export async function openLink(socket: WebSocket): Promise<CloudLink> {
  interface Waiter {
    resolve(value: unknown): void;
    reject(error: Error): void;
    output?: (text: string) => void;
  }
  const waiting = new Map<number, Waiter>();
  let next = 0;
  let closed = false;
  let hello!: { network: boolean };
  await new Promise<void>((resolve, reject) => {
    const late = setTimeout(() => socket.close(), answerMs);
    const failed = () => {
      closed = true;
      clearTimeout(late);
      // The program inside a computer that was not updated knows nothing of Code.
      reject(new Refused('The cloud computer cannot run code. Turn it off and on to update it.'));
      for (const waiter of waiting.values()) waiter.reject(new Refused(gone));
      waiting.clear();
    };
    socket.addEventListener('close', failed);
    socket.addEventListener('error', () => socket.close());
    socket.addEventListener('message', ({ data }) => {
      let message: unknown;
      try {
        message = JSON.parse(String(data));
      } catch {
        return socket.close();
      }
      if (!isObject(message)) return;
      if (isObject(message.hello) && message.hello.version === 1) {
        hello = { network: message.hello.network === true };
        clearTimeout(late);
        return resolve();
      }
      const waiter = waiting.get(Number(message.id));
      if (!waiter) return;
      if (typeof message.out === 'string') return waiter.output?.(message.out.slice(0, 64_000));
      waiting.delete(Number(message.id));
      if (typeof message.error === 'string')
        waiter.reject(new Refused(message.error.slice(0, 300)));
      else waiter.resolve(message.ok);
    });
  });

  function call(op: string, body: JsonObject, output?: (text: string) => void, ms = answerMs) {
    const id = ++next;
    const answer = new Promise<unknown>((resolve, reject) => {
      if (closed) return reject(new Refused(gone));
      const late = ms
        ? setTimeout(() => {
            waiting.delete(id);
            reject(new Refused('The cloud computer does not answer.'));
            socket.close();
          }, ms)
        : undefined;
      waiting.set(id, {
        resolve: (value) => (clearTimeout(late), resolve(value)),
        reject: (error) => (clearTimeout(late), reject(error)),
        ...(output ? { output } : {}),
      });
      socket.send(JSON.stringify({ ...body, id, op }));
    });
    return { id, answer };
  }
  const ask = (op: string, body: JsonObject) => call(op, body).answer;
  const broken = () => new Refused('The cloud computer did not answer properly.');

  return {
    ...hello,
    get closed() {
      return closed;
    },
    async list(chat, enter = async (folders) => folders) {
      const files: Remote['files'] = new Map();
      const links = new Set<string>();
      let exists = false;
      let stamp = '';
      let hashed = 0;
      let seen = 0;
      for (let level = ['']; level.length; ) {
        const next: string[] = [];
        for (let at = 0; at < level.length; at += 100) {
          const found = await ask('list', { chat, folders: level.slice(at, at + 100) });
          if (
            !isObject(found) ||
            !Array.isArray(found.files) ||
            !Array.isArray(found.links) ||
            !Array.isArray(found.folders)
          )
            throw broken();
          seen += found.files.length + found.links.length + found.folders.length;
          if (found.more || seen > cloudLimits.files)
            throw new Refused('There are too many files in the cloud computer to bring back.');
          for (const entry of found.files) {
            if (!Array.isArray(entry) || typeof entry[0] !== 'string') throw broken();
            const [path, hash, size, exec] = entry;
            if (typeof size !== 'number' || !(size >= 0)) throw broken();
            files.set(path, { hash: String(hash), size, exec: exec === true });
          }
          for (const path of found.links) links.add(String(path));
          next.push(...found.folders.map(String));
          exists = found.exists === true;
          stamp = String(found.stamp ?? '');
          hashed += Number(found.hashed) || 0;
        }
        level = next.length ? await enter(next) : [];
      }
      return { exists, stamp, hashed, files, links };
    },
    async put(chat, path, data, exec) {
      let at = 0;
      do {
        await ask('put', {
          chat,
          path,
          data: data.subarray(at, at + chunk).toString('base64'),
          first: at === 0,
          last: at + chunk >= data.length,
          exec,
        });
        at += chunk;
      } while (at < data.length);
    },
    delete: async (chat, path) => void (await ask('delete', { chat, path })),
    async get(chat, path, size) {
      const parts: Buffer[] = [];
      let at = 0;
      while (at < size) {
        const got = await ask('get', { chat, path, offset: at });
        if (!isObject(got) || typeof got.data !== 'string') throw broken();
        const part = Buffer.from(got.data, 'base64');
        if (!part.length || at + part.length > size) break;
        parts.push(part);
        at += part.length;
      }
      return Buffer.concat(parts);
    },
    remove: async (chat) => void (await ask('remove', { chat })),
    mark: async (chat, stamp) => void (await ask('mark', { chat, stamp })),
    run(chat, command, output) {
      const { id, answer } = call('run', { chat, ...command }, output, 0);
      const exited = answer.then(
        (ok) => (isObject(ok) && Number.isInteger(ok.code) ? (ok.code as number) : 1),
        (error: unknown) => {
          output((error instanceof Error ? error.message : gone) + '\n');
          return 143;
        },
      );
      return {
        exited,
        stop: () => void call('kill', { run: id }).answer.catch(() => {}),
      };
    },
    close: () => socket.close(),
  };
}

/**
 * What the copy of a chat and its place in the cloud computer last agreed on, and what was on its
 * way there since. A push that broke leaves the second, so that what arrived is not mistaken for a
 * change made there.
 */
export interface Agreed {
  files: Record<string, string>;
  sent: Record<string, string[]>;
  /** Too large to travel, so neither side touches the other's. */
  left: string[];
  /**
   * Written there after each complete exchange. A computer brought back from an older snapshot
   * holds another one, and nothing on it is then taken for a change.
   */
  stamp?: string;
}

/** Stands for "no file at this path", among hashes. */
const none = 'none';

export async function readAgreed(taskDir: string): Promise<Agreed> {
  try {
    const stored = JSON.parse(await readFile(join(taskDir, 'cloud.json'), 'utf8')) as Agreed;
    return { ...stored, sent: stored.sent ?? {} };
  } catch {
    return { files: {}, sent: {}, left: [] };
  }
}
async function keep(taskDir: string, agreed: Agreed): Promise<void> {
  const file = join(taskDir, 'cloud.json');
  await writeFile(file + '.new', JSON.stringify(agreed), { mode: 0o600 });
  await rename(file + '.new', file);
}

/** True when the computer no longer holds what was exchanged with it last. */
const lost = (agreed: Agreed, remote: Remote): boolean =>
  !!agreed.stamp && (!remote.exists || remote.stamp !== agreed.stamp);

/** Saved here first: if it does not arrive there, the next look finds another one. */
async function stamped(link: CloudLink, chat: string, taskDir: string, agreed: Agreed) {
  const stamp = randomUUID();
  await keep(taskDir, { ...agreed, stamp });
  await link.mark(chat, stamp);
}

/** Sends what differs. Says when the computer had lost what was there before. */
export async function push(
  link: CloudLink,
  copy: Copy,
  taskDir: string,
  chat: string,
): Promise<{ first: boolean; reset: boolean; count: number; left: string[] }> {
  let agreed = await readAgreed(taskDir);
  let remote = await link.list(chat, opened(copy, agreed));
  const first = !Object.keys(agreed.files).length && !Object.keys(agreed.sent).length;
  const reset = lost(agreed, remote);
  // Nothing there is left to agree about. A file that does not arrive must not look deleted there.
  if (reset || !remote.exists) {
    agreed = { files: {}, sent: {}, left: [] };
    if (remote.exists) {
      // All of it goes, so no file that the copy does not hold stays behind.
      await keep(taskDir, agreed);
      await link.remove(chat);
      remote = await link.list(chat);
    }
  }
  const files: Agreed['files'] = {};
  const left: string[] = [];
  const sending: { path: string; data: Buffer; exec: boolean }[] = [];
  let total = 0;
  for (const path of await copy.files()) {
    // The copy was made without them. Something may have written one into it since.
    if (skipped(path)) continue;
    const full = join(copy.dir, path);
    const found = await lstat(full).catch(() => null);
    // Links stay here.
    if (!found?.isFile()) continue;
    if (found.size > cloudLimits.file) {
      left.push(path);
      continue;
    }
    total += found.size;
    if (total > cloudLimits.total)
      throw new Refused('This project is too large for the cloud computer.');
    const data = await readFile(full);
    const hash = hashOf(data);
    files[path] = hash;
    if (remote.files.get(path)?.hash !== hash)
      sending.push({ path, data, exec: (found.mode & 0o100) !== 0 });
  }
  // Only what was sent before: what commands made there is theirs until it comes back.
  const deleting = [...new Set([...Object.keys(agreed.files), ...Object.keys(agreed.sent)])].filter(
    (path) => !(path in files) && remote.files.has(path),
  );
  const intend = (path: string, hash: string) =>
    (agreed.sent[path] = [...new Set([...(agreed.sent[path] ?? []), hash])]);
  for (const { path } of sending) intend(path, files[path]!);
  for (const path of deleting) intend(path, none);
  await keep(taskDir, { ...agreed, left });

  // A few at a time, so a large project does not wait for every answer.
  const queue = [...sending];
  const sent = await Promise.allSettled(
    Array.from({ length: 16 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift())
        await link.put(chat, next.path, next.data, next.exec);
    }),
  );
  const broke = sent.find((result) => result.status === 'rejected');
  if (broke) throw broke.reason;
  for (const path of deleting) await link.delete(chat, path);
  await stamped(link, chat, taskDir, { files, sent: {}, left });
  return { first, reset, count: Object.keys(files).length, left };
}

/** A path the cloud computer named, or nothing when it may not be written here. */
function accepted(path: string): boolean {
  try {
    return cleanPath(path) === path && !skipped(path) && !isSecretPath(path);
  } catch {
    return false;
  }
}

/** A file of the copy, reached through no link. */
async function target(copy: Copy, path: string): Promise<string> {
  const root = await realWithin(copy.dir, copy.dir);
  const full = join(root, path);
  if ((await realWithin(copy.dir, dirname(full))) !== dirname(full))
    throw new Refused('A link is in the way.');
  return full;
}

/**
 * Folders the ignore rules name are not opened, unless something that was sent lies in them. The
 * rules are those of the copy here, applied to names alone.
 */
export function opened(copy: Copy, agreed: Agreed): (folders: string[]) => Promise<string[]> {
  const holding = new Set<string>();
  for (const path of [...Object.keys(agreed.files), ...Object.keys(agreed.sent)])
    for (let at = path.indexOf('/'); at >= 0; at = path.indexOf('/', at + 1))
      holding.add(path.slice(0, at));
  return async (folders) => {
    const usable: string[] = [];
    for (const folder of folders) {
      // Git refuses to judge a path behind a link.
      const real =
        accepted(folder) && (await target(copy, `${folder}/x`).then(Boolean, () => false));
      if (real) usable.push(folder);
    }
    const ignored = await copy.ignored(
      usable.filter((folder) => !holding.has(folder)).map((folder) => `${folder}/`),
    );
    return usable.filter((folder) => !ignored.has(`${folder}/`));
  };
}

/** The hash of the file in the copy, `none`, or nothing for what is not a file. */
async function mine(full: string): Promise<string | undefined> {
  const found = await lstat(full).catch(() => null);
  if (!found) return none;
  return found.isFile() ? hashOf(await readFile(full)) : undefined;
}

/**
 * Brings back what commands changed there, into the copy and nowhere else. A file that changed on
 * both sides stays as it is here.
 */
export async function pull(
  link: CloudLink,
  copy: Copy,
  taskDir: string,
  chat: string,
): Promise<{ left: string[]; differ: string[]; reset: boolean }> {
  const agreed = await readAgreed(taskDir);
  const remote = await link.list(chat, opened(copy, agreed));
  const left: string[] = [];
  const differ: string[] = [];
  // Commands run only after a complete exchange, so without its stamp nothing there is theirs.
  if (!agreed.stamp || lost(agreed, remote)) return { left, differ, reset: lost(agreed, remote) };
  const paths = new Set([
    ...remote.files.keys(),
    ...Object.keys(agreed.files),
    ...Object.keys(agreed.sent),
  ]);
  const changed: { path: string; theirs: string }[] = [];
  for (const path of paths) {
    const theirs = remote.files.get(path)?.hash ?? none;
    if (theirs === (agreed.files[path] ?? none) || agreed.sent[path]?.includes(theirs)) continue;
    if (remote.links.has(path) || agreed.left.includes(path) || !accepted(path)) continue;
    // Git refuses to judge a path behind a link, and nothing is written there anyway.
    if (await target(copy, path).then(Boolean, () => false)) changed.push({ path, theirs });
    else left.push(path);
  }
  // What was sent may change, also when it is committed in spite of the rules.
  const ignored = await copy.ignored(
    changed.map(({ path }) => path).filter((path) => !(path in agreed.files)),
  );
  const agree = (path: string, hash: string) => {
    if (hash === none) delete agreed.files[path];
    else agreed.files[path] = hash;
    delete agreed.sent[path];
  };
  let total = 0;
  for (const { path, theirs } of changed) {
    if (ignored.has(path)) continue;
    try {
      const full = await target(copy, path);
      const here = await mine(full);
      // A link of the project stays a link, and a folder a folder.
      if (here === undefined) continue;
      if (here === theirs) agree(path, theirs);
      else if (here !== (agreed.files[path] ?? none)) differ.push(path);
      else if (theirs === none) {
        await rm(full);
        agree(path, theirs);
      } else {
        const { size, exec } = remote.files.get(path)!;
        total += size;
        if (size > cloudLimits.file || total > cloudLimits.total) {
          left.push(path);
          continue;
        }
        const data = await link.get(chat, path, size);
        if (hashOf(data) !== theirs) continue;
        await mkdir(dirname(full), { recursive: true });
        await writeFile(full, data);
        await chmod(full, exec ? 0o755 : 0o644);
        agree(path, theirs);
      }
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      left.push(path);
    }
  }
  await stamped(link, chat, taskDir, agreed);
  return { left, differ, reset: false };
}

/** What a first upload of this project would take, and what stays here. */
export async function outline(project: string, scratch: string): Promise<CodeCloudOutline> {
  const repo = await isRepository(project);
  const found: CodeCloudOutline = { files: 0, bytes: 0, secrets: [], large: [], links: 0 };
  for (const path of new Set(await sourceFiles(project, repo, scratch))) {
    if (path.endsWith('/')) continue;
    if (isSecretPath(path)) {
      found.secrets.push(path);
      continue;
    }
    if (skipped(path)) continue;
    const about = await lstat(join(project, path)).catch(() => null);
    if (about?.isSymbolicLink()) found.links++;
    if (!about?.isFile()) continue;
    if (about.size > cloudLimits.file) found.large.push(path);
    else {
      found.files++;
      found.bytes += about.size;
    }
  }
  found.secrets = found.secrets.slice(0, 8);
  found.large = found.large.slice(0, 8);
  return found;
}
