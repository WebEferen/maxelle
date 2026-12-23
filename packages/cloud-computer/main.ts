// The one program inside the sandbox. It is bundled into a single file.
import { spawn } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { programPort } from './protocol.js';
import { filteringProxy } from './proxy.js';
import { createComputer } from './server.js';

const home = process.env.MAXELLE_HOME ?? '/vercel/sandbox';
const profile = home + '/profile';
const secret = process.env.MAXELLE_SECRET ?? '';
if (secret.length < 32) throw new Error('No key for this session.');

const proxy = filteringProxy();
await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));

// A browser that was cut off leaves its lock in the snapshot.
for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie', 'DevToolsActivePort'])
  await rm(`${profile}/${name}`, { force: true });

const child = spawn(
  home + '/chromium',
  [
    '--remote-debugging-port=0',
    '--user-data-dir=' + profile,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-sync',
    '--password-store=basic',
    '--window-size=1280,900',
    `--proxy-server=http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    // Loopback and link-local skip the proxy otherwise.
    '--proxy-bypass-list=<-loopback>',
    '--disable-quic',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    'about:blank',
  ],
  { stdio: 'ignore' },
);
child.once('exit', () => process.exit(1));

let address = '';
for (let tries = 0; !address && tries < 400; tries++) {
  await new Promise((resolve) => setTimeout(resolve, 50));
  const [port, path] = (
    await readFile(profile + '/DevToolsActivePort', 'utf8').catch(() => '')
  ).split('\n');
  if (port && path) address = `ws://127.0.0.1:${port}${path.trim()}`;
}
if (!address) throw new Error('The browser did not start.');

const computer = await createComputer({ secret, browser: address });
computer.server.listen(programPort, '0.0.0.0');

process.once('SIGTERM', () => {
  child.removeAllListeners('exit');
  // A clean exit writes cookies out before the snapshot.
  const socket = new WebSocket(address);
  socket.addEventListener('open', () =>
    socket.send(JSON.stringify({ id: 1, method: 'Browser.close' })),
  );
  child.once('exit', () => process.exit(0));
  setTimeout(() => process.exit(0), 5000);
});
