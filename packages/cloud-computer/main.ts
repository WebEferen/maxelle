// The one program inside the sandbox. It is bundled into a single file.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import { holdCode } from './code.js';
import helper from './desktop/helper.py';
import openBrowser from './desktop/open-browser';
import session from './desktop/session.sh';
import dock from './desktop/tint2rc';
import wallpaper from './desktop/wallpaper.jpg';
import { refusedUrl } from './address.js';
import { home, person } from './install.js';
import { programPort } from './protocol.js';
import { filteringProxy } from './proxy.js';
import { createScreen, display, size } from './screen.js';
import { createComputer } from './server.js';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const profile = home + '/profile';
const keyFile = home + '/key';
// A file instead of the environment, which every program of the same user could read later.
const secret = (await readFile(keyFile, 'utf8').catch(() => '')).trim();
await rm(keyFile, { force: true });
if (secret.length < 32) throw new Error('No key for this session.');

const proxy = filteringProxy();
await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));

const folder = home + '/desktop';
await mkdir(folder, { recursive: true });
await Promise.all([
  writeFile(folder + '/helper.py', helper),
  writeFile(folder + '/session.sh', session),
  writeFile(folder + '/tint2rc', dock),
  writeFile(folder + '/open-browser', openBrowser, { mode: 0o755 }),
  writeFile(folder + '/wallpaper.jpg', wallpaper),
]);

// What a computer that was cut off leaves in its snapshot.
for (const name of ['/tmp/.X7-lock', '/tmp/.X11-unix/X7', '/tmp/maxelle-open'])
  await rm(name, { force: true });
const screen = spawn(
  'Xvfb',
  [
    display,
    '-screen',
    '0',
    `${size.width}x${size.height}x24`,
    '-ac',
    '-noreset',
    '-nolisten',
    'tcp',
    // Only the socket in /tmp, which Code does not see.
    '-nolisten',
    'local',
  ],
  { stdio: 'ignore' },
);
screen.once('exit', () => process.exit(1));
for (let tries = 0; !existsSync('/tmp/.X11-unix/X7') && tries < 200; tries++) await pause(25);

const desktop = spawn(
  'sudo',
  ['-n', '-H', '-u', person, 'dbus-run-session', '--', 'bash', folder + '/session.sh'],
  { stdio: ['pipe', 'pipe', 'ignore'], cwd: '/' },
);
desktop.once('exit', () => process.exit(1));

let browser: { address: Promise<string>; close(): Promise<void> } | undefined;
function startBrowser(url: string) {
  const child = (async () => {
    for (const name of [
      'SingletonLock',
      'SingletonSocket',
      'SingletonCookie',
      'DevToolsActivePort',
    ])
      await rm(`${profile}/${name}`, { force: true });
    return spawn(
      home + '/chromium',
      [
        '--remote-debugging-port=0',
        '--user-data-dir=' + profile,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-sync',
        '--password-store=basic',
        // Without it this build says in every window that it is for tests.
        '--disable-infobars',
        '--force-dark-mode',
        '--window-size=1180,690',
        '--window-position=50,20',
        `--proxy-server=http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
        // Loopback and link-local skip the proxy otherwise.
        '--proxy-bypass-list=<-loopback>',
        '--disable-quic',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        url,
      ],
      { stdio: 'ignore', env: { ...process.env, DISPLAY: display } },
    );
  })();
  const address = child.then(async () => {
    for (let tries = 0; tries < 400; tries++) {
      await pause(50);
      const [port, path] = (
        await readFile(profile + '/DevToolsActivePort', 'utf8').catch(() => '')
      ).split('\n');
      if (port && path) return `ws://127.0.0.1:${port}${path.trim()}`;
    }
    throw new Error('The browser did not start.');
  });
  const mine = {
    address,
    // A clean exit writes cookies out before the snapshot.
    async close() {
      const process = await child;
      const gone = new Promise((resolve) => process.once('exit', resolve));
      const socket = new WebSocket(await address);
      socket.addEventListener('open', () =>
        socket.send(JSON.stringify({ id: 1, method: 'Browser.close' })),
      );
      await gone;
    },
  };
  const forget = () => {
    if (browser === mine) browser = undefined;
  };
  void child.then((process) => process.once('exit', forget));
  address.catch(forget);
  return mine;
}

const code = await holdCode().catch((error: unknown) => {
  console.error('Code is off: ' + (error instanceof Error ? error.message : 'failed'));
  return undefined;
});
const computer = createComputer({
  ...(code ? { code } : {}),
  secret,
  screen: createScreen(desktop),
  downloads: `/home/${person}/Downloads`,
  browser: (url = 'about:blank') => (browser ??= startBrowser(url)).address,
});
computer.server.listen(programPort, '0.0.0.0');

// The dock and links in other apps ask for the browser here.
const asked = spawn('bash', [
  '-c',
  'mkfifo -m 622 "$1" && chmod 622 "$1" && exec 3<>"$1" && while read -r line <&3; do printf "%s\\n" "$line"; done',
  'asked',
  '/tmp/maxelle-open',
]);
createInterface({ input: asked.stdout }).on('line', (line) => {
  const url = line === 'about:blank' || !refusedUrl(line) ? line : 'about:blank';
  computer.openBrowser(url).catch(() => {});
});

process.once('SIGTERM', () => {
  for (const child of [screen, desktop]) child.removeAllListeners('exit');
  setTimeout(() => process.exit(0), 5000);
  (browser?.close() ?? Promise.resolve()).finally(() => process.exit(0));
});
