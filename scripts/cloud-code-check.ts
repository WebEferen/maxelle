/**
 * The live try of Code in the cloud computer, for the person whose computer it is, after a deploy:
 *
 *   npm run compile && node .build/scripts/cloud-code-check.js [--github] [--project <folder>] [--idle]
 *
 * Close Maxelle first: signing in comes back to the port the app listens on. The script signs in as
 * its own device, uses the hours of the month, turns the computer off at the end and signs out.
 * `--project` also uploads that folder, times it and removes it. `--idle` waits 16 minutes to see
 * the hours stop by themselves. No model is called.
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { programPort } from '../packages/cloud-computer/protocol.js';
import { openLink, outline, push, type CloudLink, type CodeCloud } from '../packages/code/cloud.js';
import { createCopy } from '../packages/code/copy.js';
import { createCode, type CodeReply } from '../packages/code/service.js';
import type { CodeChat } from '../packages/code/types.js';
import type { Vault } from '../packages/integrations/vault.js';
import { createAccount } from '../packages/runtime/account.js';
import { createCloudComputer, type CloudComputer } from '../packages/runtime/computer.js';

export interface CheckParts {
  computer: Pick<CloudComputer, 'code' | 'hold' | 'view' | 'agent' | 'apps' | 'act' | 'close'>;
  report(name: string, ok: boolean, detail?: string): void;
  /** A folder of the person to upload and remove, to see how long it takes. */
  project?: string;
  /** Install a package from the registry. */
  install: boolean;
  /**
   * Try the walls, which opens real connections. Off where the computer is not a real one, such as
   * a run against the program on this machine.
   */
  walls: boolean;
}

/** A reason without anything that points somewhere or lets someone in. */
export function plain(text: string): string {
  return text
    .replace(/\b[a-z]+:\/\/\S+/gi, '…')
    .replace(/\S+@\S+/g, '…')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '…')
    .replace(/[\w.-]{24,}/g, '…')
    .replace(/\s+/g, ' ')
    .slice(0, 160);
}
const why = (error: unknown) => (error instanceof Error ? error.message : 'it failed');

/** Runs in the cloud computer and prints what it could reach and see, as one line of JSON. */
const probe = `
const fs = require('fs'), net = require('net'), os = require('os');
const tcp = (host, port) => new Promise((done) => {
  const socket = net.connect({ host, port });
  const end = (open) => (socket.destroy(), done(open));
  socket.setTimeout(5000, () => end(false));
  socket.once('connect', () => end(true));
  socket.once('error', () => end(false));
});
const list = (folder) => { try { return fs.readdirSync(folder).length; } catch { return 0; } };
(async () => {
  const own = net.createServer().listen(0, '127.0.0.1');
  await new Promise((done) => own.once('listening', done));
  console.log(JSON.stringify({
    user: os.userInfo().username,
    internet: await tcp('registry.npmjs.org', 443),
    program: await tcp('127.0.0.1', ${programPort}),
    loopback: await tcp('127.0.0.1', own.address().port),
    metadata: await tcp('169.254.169.254', 80),
    hidden: list('/vercel/sandbox') + list('/home/maxelle'),
    others: (() => { try { return fs.readdirSync('/proc'); } catch { return []; } })().some((id) => {
      try { return fs.readFileSync('/proc/' + id + '/cmdline', 'utf8').includes('computer.mjs'); }
      catch { return false; }
    }),
  }));
  own.close();
})();`;

interface Seen {
  user: string;
  internet: boolean;
  program: boolean;
  loopback: boolean;
  metadata: boolean;
  hidden: number;
  others: boolean;
}

async function look(link: CloudLink, chat: string, network: boolean): Promise<Seen> {
  let output = '';
  const run = link.run(
    chat,
    { argv: ['node', '-e', probe], network, ci: true },
    (text) => (output += text),
  );
  const late = setTimeout(run.stop, 90_000);
  const code = await run.exited;
  clearTimeout(late);
  const line = output.split('\n').find((entry) => entry.startsWith('{'));
  if (code !== 0 || !line) throw new Error(`The probe ended with code ${code}.`);
  return JSON.parse(line) as Seen;
}

async function walls(parts: CheckParts, link: CloudLink): Promise<void> {
  const { report } = parts;
  const chat = randomUUID();
  try {
    const off = await look(link, chat, false);
    report('commands run as their own user', off.user === 'maxelle-code');
    report('a command without network reaches nothing outside', !off.internet && !off.metadata);
    report('a command without network does not reach the program', !off.program);
    report('commands do not see the program or the desktop files', off.hidden === 0);
    report('commands do not see the other processes', !off.others);
    report('commands can get the network', link.network);
    if (!link.network) return;
    const on = await look(link, chat, true);
    report('a command with network reaches the internet', on.internet);
    report(
      'a command with network does not reach the computer itself',
      !on.program && !on.loopback,
    );
    report('a command with network does not reach private addresses', !on.metadata);
    report('with network, the program and the desktop files stay hidden', on.hidden === 0);
  } finally {
    await link.remove(chat).catch(() => {});
  }
}

const files = (install: boolean) => ({
  'package.json': JSON.stringify({
    name: 'maxelle-check',
    type: 'module',
    scripts: { test: 'node --test' },
    ...(install ? { dependencies: { ms: '2.1.3' } } : {}),
  }),
  'sum.js': 'export const sum = (a, b) => a - b;\n',
  'sum.test.js': `import assert from 'node:assert/strict';
import test from 'node:test';
${install ? "import ms from 'ms';\n" : ''}import { sum } from './sum.js';
test('adds', () => assert.equal(sum(2, 3), 5));
${install ? "test('has the package', () => assert.equal(ms('1s'), 1000));\n" : ''}`,
});

/** A model that does what the check needs: installs, runs the tests, fixes the sum. */
function scripted(install: boolean, outputs: string[]): CodeReply {
  let round = 0;
  return async (_input, tools) => {
    const run = async (argv: string[], network = false) =>
      outputs.push((await tools.call('run_command', { argv, network })).text);
    if (round++ === 0) {
      if (install) await run(['npm', 'install', '--no-audit', '--no-fund'], true);
      await run(['npm', 'test']);
    } else await tools.call('replace_in_file', { path: 'sum.js', old: 'a - b', new: 'a + b' });
    return { text: 'Done.' };
  };
}

async function service(parts: CheckParts, cloud: CodeCloud, temp: string): Promise<string[]> {
  const { report, install } = parts;
  const root = join(temp, 'project');
  await mkdir(root);
  for (const [name, text] of Object.entries(files(install)))
    await writeFile(join(root, name), text);
  const outputs: string[] = [];
  const code = createCode({
    dir: join(temp, 'code'),
    appData: join(temp, 'data'),
    reply: scripted(install, outputs),
    cloud,
  });
  const act = <T>(step: string, body: object) => code.act(step, { ...body }) as Promise<T>;
  let chat = '';
  try {
    const { project } = await act<{ project: string }>('add', { path: root });
    await act('allow-cloud', { project });
    ({ chat } = await act<{ chat: string }>('send', {
      project,
      text: 'Make the tests pass.',
      where: 'cloud',
      check: 'npm test',
      provider: 'ollama',
      model: 'none',
      agent: 'check',
      agentName: 'Check',
    }));
    const end = Date.now() + 10 * 60_000;
    let now: CodeChat;
    for (;;) {
      now = await act<CodeChat>('chat', { chat });
      if (now.ask) await act('answer', { chat, ask: now.ask.id, answer: 'once' }).catch(() => {});
      else if (!['running', 'waiting'].includes(now.state)) break;
      if (Date.now() > end) throw new Error('The chat did not finish.');
      await pause(500);
    }
    if (install)
      report('npm install, after asking for the network', /^Exit code 0/.test(outputs[0] ?? ''));
    report('work until done runs rounds until npm test passes', now.state === 'review', now.reason);
    await act('accept', { chat });
    report(
      'the change comes back and Accept writes it here',
      (await readFile(join(root, 'sum.js'), 'utf8')).includes('a + b'),
    );
  } finally {
    if (chat) await act('remove-chat', { chat }).catch(() => {});
    await code.close();
  }
  return chat ? [chat] : [];
}

async function upload(parts: CheckParts, link: CloudLink, temp: string): Promise<void> {
  const root = await realpath(resolve(parts.project!));
  const task = join(temp, 'upload');
  const scratch = join(temp, 'outline');
  await mkdir(task);
  await mkdir(scratch);
  const about = await outline(root, scratch);
  const chat = randomUUID();
  const { copy } = await createCopy(root, task, `maxelle-check-${chat.slice(0, 8)}`, false);
  try {
    const started = Date.now();
    const { count } = await push(link, copy, task, chat);
    const seconds = Math.round((Date.now() - started) / 1000);
    const again = Date.now();
    await push(link, copy, task, chat);
    parts.report(
      'upload of your project',
      true,
      `${count} files, ${Math.round(about.bytes / 1024)} KB, ${seconds} s, then ${Math.round((Date.now() - again) / 1000)} s with nothing new`,
    );
  } finally {
    await link.remove(chat).catch(() => {});
    await copy.remove();
  }
}

async function others(parts: CheckParts): Promise<void> {
  const { computer, report } = parts;
  const tried = async (name: string, work: () => Promise<boolean>) => {
    try {
      report(name, await work());
    } catch (error) {
      report(name, false, why(error));
    }
  };
  await tried('the browser still answers', async () => {
    const agent = await computer.agent();
    try {
      await agent.send('Target.setDiscoverTargets', { discover: true });
      return true;
    } finally {
      agent.close();
    }
  });
  await tried('the desktop apps still answer', async () => {
    const apps = await computer.apps();
    try {
      await apps.call('apps', {});
      return true;
    } finally {
      apps.close();
    }
  });
  await tried('the live view still shows the screen', async () => {
    for (let tries = 0; tries < 10; tries++) {
      const seen = (await computer.act('view', { width: 640, after: 0 })) as { data?: string };
      if (seen.data) return true;
    }
    return false;
  });
}

export async function checkCode(parts: CheckParts): Promise<void> {
  const { computer, report } = parts;
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'mx-check-')));
  const cloud: CodeCloud = {
    socket: () => computer.code(),
    hold: () => computer.hold(),
    view: () => computer.view(),
  };
  const stage = async (name: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      report(name, false, why(error));
    }
  };
  let link: CloudLink | undefined;
  try {
    await stage('the computer starts and can run code', async () => {
      link = await openLink(await computer.code());
      report('the computer starts and can run code', true);
    });
    if (!link) return;
    const open = link;
    if (parts.walls) await stage('the walls around commands', () => walls(parts, open));
    let chats: string[] = [];
    await stage('a chat in the cloud', async () => {
      chats = await service(parts, cloud, temp);
    });
    for (const chat of chats)
      await stage('a removed chat leaves no files there', async () => {
        // Removing goes on by itself for a moment.
        let exists = true;
        for (let tries = 0; tries < 20 && exists; tries++) {
          await pause(500);
          exists = (await open.list(chat)).exists;
        }
        if (exists) await open.remove(chat);
        report('a removed chat leaves no files there', !exists);
      });
    if (parts.project) await stage('upload of your project', () => upload(parts, open, temp));
    await others(parts);
  } finally {
    link?.close();
    await rm(temp, { recursive: true, force: true, maxRetries: 10 });
  }
}

/** Keeps the tokens of this run in memory only. */
function memory(): Vault {
  const held = new Map<string, { url: string; value: string }>();
  return {
    get: (id, url) => (held.get(id)?.url === url ? held.get(id)?.value : undefined),
    set: (id, url, value) => void held.set(id, { url, value }),
    delete: (id) => void held.delete(id),
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const at = args.indexOf('--project');
  let failed = false;
  const report = (name: string, ok: boolean, detail?: string) => {
    failed ||= !ok;
    console.log(`${ok ? 'pass' : 'fail'} ${name}${detail ? `: ${plain(detail)}` : ''}`);
  };
  const port = 47831;
  let finish: (() => void) | undefined;
  const signedIn = new Promise<void>((done) => (finish = done));
  const account = createAccount({
    vault: memory(),
    durable: true,
    callback: () => `http://127.0.0.1:${port}/oauth/callback`,
    hooks: { list: () => [], receive: async () => {} },
  });
  const server = createServer((request, response) => {
    const path = request.url ?? '';
    if (!path.startsWith('/oauth/callback?')) return void response.writeHead(404).end();
    void account
      .finish(new URLSearchParams(path.slice(path.indexOf('?') + 1)))
      .then((mine) => {
        response.end(mine ? 'Signed in. You can close this page.' : 'This sign-in is not waiting.');
        if (mine) finish!();
      })
      .catch(() => response.end('Signing in did not work.'));
  });
  const computer = createCloudComputer({ service: (body, ms) => account.computer(body, ms) });
  let ended = false;
  const end = async () => {
    if (ended) return;
    ended = true;
    await computer.close();
    await account.act('leave', {}).catch(() => {});
    server.close();
  };
  process.once('SIGINT', () => void end().finally(() => process.exit(1)));
  try {
    await new Promise<void>((done, fail) => {
      server.once('error', () => fail(new Error('Close Maxelle first, then run this again.')));
      server.listen(port, '127.0.0.1', done);
    });
    await account.act('sign-in', { provider: args.includes('--github') ? 'github' : 'google' });
    const waiting = new AbortController();
    await Promise.race([
      signedIn,
      pause(5 * 60_000, undefined, { signal: waiting.signal }).then(() => {
        throw new Error('Nobody signed in within five minutes.');
      }),
    ]).finally(() => waiting.abort());
    report('sign in', true);
    await checkCode({
      computer,
      report,
      install: true,
      walls: true,
      ...(at >= 0 && args[at + 1] ? { project: args[at + 1] } : {}),
    });
    if (args.includes('--idle')) {
      await pause(16 * 60_000);
      const { state } = (await account.computer({ step: 'status' })) as { state?: string };
      report('the hours stop by themselves when nothing happens', state === 'off');
    }
  } catch (error) {
    report('the check could run to its end', false, why(error));
  } finally {
    await end().catch(() => report('the computer was turned off', false));
  }
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
