/** The real runtime service of the app, on a free port and with an empty data folder. */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { screenVideo } from './screen-video.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Runtime {
  origin: string;
  token: string;
  /** Pages it would have opened in the browser of the person. */
  opened: string[];
  /** Addresses it tried to reach that have no fake. A test fails when this is not empty. */
  blocked: string[];
  log(): string;
  stop(): Promise<void>;
}

const screenHelper = `#!${process.execPath}
const image = require('node:fs').readFileSync(${JSON.stringify(
  join(process.cwd(), 'packages/cloud-computer/desktop/wallpaper.jpg'),
)}, 'base64');
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, op } = JSON.parse(line);
  if (op === 'video_start')
    ${JSON.stringify(screenVideo)}.forEach((part, at) =>
      setTimeout(
        () => console.log(JSON.stringify({ event: 'video', n: at + 1, width: 640, height: 400, ...part })),
        50 * at,
      ),
    );
  const ok = { film: { image }, phone_at: { role: 'button', name: 'Send', app: 'Mail' } }[op] ?? null;
  console.log(JSON.stringify({ id, ok }));
});
`;

export async function startRuntime(
  routes: Record<string, string>,
  /** Commands of a chat that works in a folder may really run. */
  programs = false,
  /** Answers the calendar scripts of macOS. */
  calendar = '',
  /** Stands in for the helper that takes pictures of the screen. */
  screen = false,
  /** Node scripts that stand in for programs on this computer, by their names. */
  installed: Record<string, string> = {},
  /** A folder with bare repositories that stands in for github.com. */
  github = '',
): Promise<Runtime> {
  const home = await mkdtemp(join(tmpdir(), 'maxelle-e2e-'));
  const helper = join(home, 'screen-helper');
  if (screen) await writeFile(helper, screenHelper, { mode: 0o755 });
  await mkdir(join(home, 'programs'));
  for (const [name, script] of Object.entries(installed))
    await writeFile(join(home, 'programs', name), `#!${process.execPath}\n${script}`, {
      mode: 0o755,
    });
  const data = join(home, 'data', 'integrations');
  const child = spawn(
    process.execPath,
    [
      '--import',
      new URL('preload.js', import.meta.url).href,
      fileURLToPath(new URL('../../../packages/runtime/server.js', import.meta.url)),
    ],
    {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        USERPROFILE: home,
        TMPDIR: tmpdir(),
        MAXELLE_INTEGRATIONS_DIR: data,
        MAXELLE_NATIVE_CHILD: '1',
        MAXELLE_BROWSER_HEADLESS: '1',
        E2E_ROUTES: JSON.stringify(routes),
        // Where Codex, Antigravity and Claude Code are looked for. Never the real ones.
        MAXELLE_PROGRAMS_DIR: join(home, 'programs'),
        ...(screen ? { MAXELLE_CONTROL_BIN: helper } : {}),
        ...(programs ? { E2E_PROGRAMS: '1' } : {}),
        ...(github ? { E2E_GITHUB: github } : {}),
        // The window runs in UTC, and both have to agree on what day an event is.
        ...(calendar ? { E2E_CALENDAR: calendar, TZ: 'UTC' } : {}),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  const opened: string[] = [];
  const blocked: string[] = [];
  let log = '';
  let port = 0;
  const stopped = new Promise<void>((done) => child.once('exit', () => done()));
  await new Promise<void>((ready, failed) => {
    const timer = setTimeout(() => failed(new Error('The runtime did not start.\n' + log)), 60_000);
    let up = false;
    const settle = () => {
      if (up && port) {
        clearTimeout(timer);
        ready();
      }
    };
    child.stdout.on('data', (chunk: Buffer) => {
      log += chunk;
      up ||= log.includes('MAXELLE_RUNTIME_READY');
      settle();
    });
    let rest = '';
    child.stderr.on('data', (chunk: Buffer) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith('E2E ')) {
          log += line + '\n';
          continue;
        }
        const said = JSON.parse(line.slice(4)) as Record<string, string>;
        if (said.port) port = Number(said.port);
        if (said.opened) opened.push(said.opened);
        if (said.blocked) blocked.push(said.blocked);
      }
      settle();
    });
    void stopped.then(() => failed(new Error('The runtime stopped.\n' + log)));
    // The vault key, as the desktop host writes it first.
    child.stdin.write(randomBytes(32).toString('hex') + '\n');
  });
  const token = (await readFile(join(data, 'control-token'), 'utf8')).trim();
  return {
    origin: `http://127.0.0.1:${port}`,
    token,
    opened,
    blocked,
    log: () => log,
    async stop() {
      child.stdin.end();
      const late = setTimeout(() => child.kill('SIGKILL'), 5000);
      await stopped;
      clearTimeout(late);
      await rm(home, { recursive: true, force: true });
    },
  };
}
