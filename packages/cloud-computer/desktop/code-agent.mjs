// Holds the copies of Code chats and runs their commands. It runs as a user of its own, so what
// it reads, writes and starts can reach nothing of the browser or of the program around it.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

const root = process.argv[2];
const chunk = 120_000;
const largest = 5 * 1024 * 1024;
const mostFiles = 20_000;
const mostRunning = 8;
const running = new Map();

const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');

function chatFolder(chat) {
  if (!/^[0-9a-f-]{8,64}$/.test(String(chat))) throw new Error('No such chat.');
  return join(root, 'chats', chat);
}

/** Outside the chat's folder. The app treats whatever it did not write here itself as a reset. */
function stampFile(chat) {
  chatFolder(chat);
  return join(root, 'stamps', chat);
}

async function stampOf(chat) {
  const file = stampFile(chat);
  const about = await lstat(file).catch(() => null);
  if (!about?.isFile() || about.size > 100) return '';
  return String((await read(file, 0, about.size)) ?? '');
}

/** A plain path inside the chat, with no link on the way that could lead elsewhere. */
async function inside(chat, path, make = false) {
  const parts = String(path).split('/');
  if (
    String(path).length > 1024 ||
    parts.some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git') ||
    /[\0\\]/.test(path)
  )
    throw new Error('This path cannot be used.');
  let folder = chatFolder(chat);
  if (make) await mkdir(folder, { recursive: true });
  for (const part of parts.slice(0, -1)) {
    folder = join(folder, part);
    let found = await lstat(folder).catch(() => null);
    if (!found && make) {
      await mkdir(folder);
      found = await lstat(folder);
    }
    if (found && !found.isDirectory()) throw new Error('This path cannot be used.');
  }
  return join(folder, parts.at(-1));
}

/** Hashes of files that look as they did when they were read. */
const hashes = new Map();

async function describe(full, path, found) {
  const about = await lstat(full, { bigint: true }).catch(() => null);
  if (!about) return;
  const size = Number(about.size);
  const stamp = [about.size, about.mtimeNs, about.ctimeNs, about.ino].join(' ');
  let hash = hashes.get(full)?.stamp === stamp ? hashes.get(full).hash : '';
  if (!hash && size <= largest) {
    const data = await read(full, 0, size);
    if (!data) return;
    hash = createHash('sha256').update(data).digest('hex');
    found.hashed++;
    // A file written a moment ago could change again within one tick of the clock.
    if (Date.now() - Number(about.mtimeMs) > 1000) hashes.set(full, { stamp, hash });
  }
  found.files.push([path, hash, size, (about.mode & 0o100n) !== 0n]);
}

async function read(full, offset, length) {
  const file = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null);
  if (!file) return null;
  try {
    const data = Buffer.alloc(length);
    const { bytesRead } = await file.read(data, 0, length, offset);
    return data.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

function environment(chat, ci) {
  const home = join(root, 'homes', chat);
  return {
    PATH: [dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(delimiter),
    HOME: home,
    TMPDIR: join(home, 'tmp'),
    LANG: 'C.UTF-8',
    ...(ci ? { CI: '1' } : {}),
  };
}

async function start(id, { chat, argv, ci }) {
  if (!Array.isArray(argv) || !argv.length || argv.some((part) => typeof part !== 'string'))
    throw new Error('No command.');
  if (running.size >= mostRunning) throw new Error('Too many commands are running.');
  const env = environment(chat, ci === true);
  await mkdir(env.TMPDIR, { recursive: true });
  await mkdir(chatFolder(chat), { recursive: true });
  const child = spawn(argv[0], argv.slice(1), {
    cwd: chatFolder(chat),
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  running.set(id, child);
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (text) => {
      for (let at = 0; at < text.length; at += 32_000) send({ id, out: text.slice(at, at + 32_000) });
    });
  }
  const done = (code) => {
    if (!running.delete(id)) return;
    send({ id, ok: { code } });
  };
  child.on('error', () => {
    send({ id, out: `The program “${argv[0]}” was not found on the cloud computer.\n` });
    done(127);
  });
  child.on('exit', (code) => {
    // What it left running in its group goes with it.
    stop(child);
    setTimeout(() => done(code ?? 143), 200);
  });
}

function stop(child) {
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

const steps = {
  /**
   * What lies in these folders, one level of each. The app says which folders to open next, so
   * what its ignore rules name is never read here.
   */
  async list({ chat, folders }) {
    const base = chatFolder(chat);
    const found = { exists: !!(await lstat(base).catch(() => null)), files: [], links: [], folders: [], hashed: 0, stamp: await stampOf(chat) };
    for (const folder of folders) {
      const full = folder ? dirname(await inside(chat, folder + '/x')) : base;
      for (const entry of await readdir(full, { withFileTypes: true }).catch(() => [])) {
        if (entry.name === 'node_modules' || entry.name.toLowerCase() === '.git') continue;
        if (found.files.length + found.links.length + found.folders.length >= mostFiles)
          return { ...found, more: true };
        const path = folder ? folder + '/' + entry.name : entry.name;
        if (entry.isDirectory()) found.folders.push(path);
        else if (entry.isSymbolicLink()) found.links.push(path);
        else if (entry.isFile()) await describe(join(full, entry.name), path, found);
      }
    }
    return found;
  },
  async mark({ chat, stamp }) {
    const file = stampFile(chat);
    await mkdir(dirname(file), { recursive: true });
    await rm(file, { recursive: true, force: true, maxRetries: 10 });
    await writeFile(file, String(stamp).slice(0, 100), { flag: 'wx' });
  },
  // Written beside and moved into place with its last piece, so a file is old or new, never half.
  async put({ chat, path, data, first, last, exec }) {
    const full = await inside(chat, path, true);
    const part = join(root, 'parts', createHash('sha256').update(chat + '/' + path).digest('hex'));
    await mkdir(dirname(part), { recursive: true });
    if (first) await rm(part, { force: true });
    const file = await open(
      part,
      constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW,
    );
    try {
      await file.write(Buffer.from(String(data), 'base64'));
      if ((await file.stat()).size > largest) throw new Error('The file is too large.');
      await file.chmod(exec ? 0o755 : 0o644);
    } finally {
      await file.close();
    }
    if (!last) return;
    const found = await lstat(full).catch(() => null);
    if (found?.isDirectory()) await rm(full, { recursive: true, force: true, maxRetries: 10 });
    await rename(part, full);
  },
  async delete({ chat, path }) {
    await rm(await inside(chat, path), { force: true });
  },
  async get({ chat, path, offset }) {
    const full = await inside(chat, path);
    const data = await read(full, Number(offset) || 0, chunk);
    if (!data) throw new Error('The file cannot be read.');
    return { data: data.toString('base64') };
  },
  async remove({ chat }) {
    for (const folder of [stampFile(chat), chatFolder(chat), join(root, 'homes', chat)])
      await rm(folder, { recursive: true, force: true, maxRetries: 10 });
  },
};

/** One at a time, so the pieces of a file arrive in order. */
let turn = Promise.resolve();
const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    return;
  }
  const { id, op } = request;
  if (op === 'kill') {
    const child = running.get(request.run);
    if (child) stop(child);
    return send({ id, ok: null });
  }
  turn = turn.then(async () => {
    try {
      if (op === 'run') return await start(id, request);
      if (!Object.hasOwn(steps, op)) throw new Error('This is not allowed here.');
      send({ id, ok: (await steps[op](request)) ?? null });
    } catch (error) {
      send({ id, error: error instanceof Error ? error.message : 'It failed.' });
    }
  });
});
// The program around it closed the line, so everything started here ends.
lines.on('close', () => {
  for (const child of running.values()) stop(child);
  process.exit(0);
});
