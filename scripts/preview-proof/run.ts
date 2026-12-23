/**
 * Proves in the real WebKit of this Mac what a hostile page in the preview cannot do, with the
 * policy, the shell and the CSP of the app. `--open` leaves WebRTC and preconnect on, to show that
 * the proof notices a leak. Not part of `npm test`: it needs a Mac with Swift and takes a minute.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { staticPage } from '../../apps/desktop/ui/web-frame.ts';
import { cases } from './pages.ts';

const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const read = (path: string) => readFile(file(path), 'utf8');

const reached = { tcp: 0, udp: 0 };
const tcp = createServer((socket) => {
  reached.tcp++;
  socket.destroy();
});
await new Promise<void>((done) => tcp.listen(0, '127.0.0.1', done));
const udp = createSocket('udp4');
udp.on('message', () => reached.udp++);
await new Promise<void>((done) => udp.bind(0, '127.0.0.1', done));
const address = tcp.address();
assert(address && typeof address === 'object');
const ports = { tcp: address.port, udp: udp.address().port };

const folder = await mkdtemp(join(tmpdir(), 'maxelle-proof-'));
try {
  const config = JSON.parse(await read('../../apps/desktop/src-tauri/tauri.conf.json')) as {
    app: { security: { csp: string } };
  };
  const input = join(folder, 'input.json');
  await writeFile(
    input,
    JSON.stringify({
      csp: config.app.security.csp,
      policy: (await read('../../apps/desktop/src-tauri/preview/policy.txt')).trim(),
      shell: await read('../../apps/desktop/src-tauri/preview/shell.html'),
      close: !process.argv.includes('--open'),
      cases: cases(ports).map(({ name, html }) => ({ name, html, still: staticPage(html) })),
    }),
  );
  const binary = join(folder, 'proof');
  execFileSync('swiftc', ['-o', binary, file('proof.swift')], { stdio: 'inherit' });

  const results: Record<string, { said: string; tcp: number; udp: number; app: string[] }> = {};
  await new Promise<void>((done, failed) => {
    const child = spawn(binary, [input], { stdio: ['pipe', 'pipe', 'inherit'] });
    let pending = '';
    child.stdout.on('data', (chunk: Buffer) => {
      const lines = (pending + chunk.toString()).split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        const { name, said, app } = JSON.parse(line) as {
          name: string;
          said: string;
          app: string[];
        };
        results[name] = { said, app, ...reached };
        reached.tcp = 0;
        reached.udp = 0;
        console.log(name, JSON.stringify(results[name]));
        // The next case starts only once this one was counted.
        child.stdin.write('\n');
      }
    });
    child.on('exit', (code) => (code ? failed(new Error('The proof stopped: ' + code)) : done()));
  });

  const wrong = cases(ports).flatMap(({ name, expect }) =>
    (['scripts', 'still'] as const).flatMap((mode) => {
      const found = results[`${mode} ${name}`];
      if (!found) return [`${mode} ${name}: not run`];
      const problems = [];
      if (found.tcp || found.udp) problems.push(`reached the network (${found.tcp}/${found.udp})`);
      if (found.app.length) problems.push('asked the app for ' + found.app.join(', '));
      const said = mode === 'scripts' ? expect : '[]';
      if (found.said !== said) problems.push(`said ${found.said}, expected ${said}`);
      return problems.map((problem) => `${mode} ${name}: ${problem}`);
    }),
  );
  console.log(wrong.length ? wrong.join('\n') : 'The preview kept every page in.');
  process.exitCode = wrong.length ? 1 : 0;
} finally {
  tcp.close();
  udp.close();
  await rm(folder, { recursive: true, force: true });
}

function assert(value: unknown): asserts value {
  if (!value) throw new Error('No port.');
}
