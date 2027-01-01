/**
 * Loaded into the runtime before anything else. Outside addresses go to the fakes the harness
 * names, and every other way off this computer fails and is reported.
 */
import type * as Processes from 'node:child_process';
import type * as Dns from 'node:dns/promises';
import type * as Http from 'node:http';
import type * as Https from 'node:https';
import type * as Files from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import type * as Net from 'node:net';

const load = createRequire(import.meta.url);
const net = load('node:net') as typeof Net;
const dns = load('node:dns/promises') as typeof Dns;
const http = load('node:http') as typeof Http;
const https = load('node:https') as typeof Https;
const processes = load('node:child_process') as typeof Processes;

/** Origin of an outside service to the address of its fake. */
const routes = new Map<string, string>(Object.entries(JSON.parse(process.env.E2E_ROUTES ?? '{}')));
const report = (line: object) => void process.stderr.write(`E2E ${JSON.stringify(line)}\n`);
const loopback = (host: string) => /^(localhost|127(\.\d+){3}|::1|\[::1\])$/.test(host);
const refuse = (where: string): never => {
  report({ blocked: where });
  throw new Error(`e2e: nothing may reach ${where}`);
};
const rerouted = (url: URL) => {
  const to = routes.get(url.origin);
  return to ? new URL(to + url.pathname + url.search) : undefined;
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (loopback(url.hostname)) return realFetch(input, init);
  const to = rerouted(url) ?? refuse(url.origin);
  return realFetch(input instanceof Request ? new Request(to, input) : to, init);
};

const Socket = globalThis.WebSocket;
globalThis.WebSocket = class extends Socket {
  constructor(address: string | URL, protocols?: string | string[]) {
    const url = new URL(address);
    const web = new URL(url.href.replace(/^ws/, 'http'));
    const to = loopback(url.hostname) ? web : (rerouted(web) ?? refuse(url.origin));
    super(to.href.replace(/^http/, 'ws'), protocols);
  }
};

// MCP servers are reached by a checked address of their public name, not through fetch.
const realLookup = dns.lookup;
dns.lookup = (async (name: string, options: object) =>
  [...routes.keys()].some((origin) => new URL(origin).hostname === name)
    ? [{ address: '8.8.8.8', family: 4 }]
    : realLookup(name, options)) as typeof dns.lookup;
const realRequest = https.request;
https.request = ((...args: Parameters<typeof https.request>) => {
  const [url, options, answer] = args as [URL, Https.RequestOptions, () => void];
  if (!(url instanceof URL) || loopback(url.hostname)) return realRequest(...args);
  const to = rerouted(url) ?? refuse(url.origin);
  return http.request(to, { ...options, lookup: undefined }, answer);
}) as typeof https.request;

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (this: Net.Socket, ...args: unknown[]) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const to =
    typeof first === 'object' && first ? (first as { host?: string; path?: string }) : null;
  const host = to
    ? to.path
      ? ''
      : (to.host ?? 'localhost')
    : typeof args[1] === 'string' && args[1];
  if (host && !loopback(host)) refuse(host);
  return connect.apply(this, args as Parameters<typeof connect>);
} as typeof connect;

// The runtime listens on a fixed port. Each test gets one of its own.
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (this: Net.Server, ...args: unknown[]) {
  if (args[0] === 47831) {
    args[0] = 0;
    this.once('listening', () => report({ port: (this.address() as { port: number }).port }));
  }
  return listen.apply(this, args as Parameters<typeof listen>);
} as typeof listen;

/**
 * No program starts, but for the commands of a test that works in a folder. A page that would open
 * in the browser of the person is only noted.
 */
const realSpawn = processes.spawn;
/** The scripts a test put there as programs of this computer. */
const isFake = (command: string) => {
  const folder = process.env.MAXELLE_PROGRAMS_DIR;
  const { existsSync, realpathSync } = load('node:fs') as typeof Files;
  return (
    !!folder &&
    existsSync(folder) &&
    existsSync(command) &&
    realpathSync(command).startsWith(realpathSync(folder) + '/')
  );
};
/** Repositories of a test stand in for github.com. The protocol stays closed for anything else. */
const toLocal = (args: string[]): string[] => {
  const github = process.env.E2E_GITHUB;
  return github
    ? args.map((arg) =>
        arg === 'protocol.https.allow=always'
          ? 'protocol.file.allow=always'
          : // The address kept in a clone stays the real one.
            args.includes('set-url')
            ? arg
            : arg.replace(/^https:\/\/github\.com\//, `file://${github}/`),
      )
    : args;
};
/** git of this computer, in the folders of a test and never over the network. */
const isGit = (command: string, args: unknown) =>
  !!process.env.E2E_PROGRAMS &&
  /[/\\]git(\.exe)?$/.test(command) &&
  (!!process.env.E2E_GITHUB ||
    !(args as string[]).some((arg) => /^(clone|fetch|pull|push|ls-remote)$/.test(arg)));
const realExecFile = processes.execFile;
processes.spawn = ((command: string, args: string[] = [], options?: object) => {
  if (process.env.E2E_PROGRAMS && /[/\\]code[/\\]supervisor\.js$/.test(args[0] ?? ''))
    return realSpawn(command, args, options ?? {});
  // The stand-in for the helper that takes pictures of the screen.
  if (process.env.MAXELLE_CONTROL_BIN && command === process.env.MAXELLE_CONTROL_BIN)
    return realSpawn(command, args, options ?? {});
  if (isFake(command)) return realSpawn(command, args, options ?? {});
  const opener = /(^|\/|\\)(open|xdg-open|rundll32\.exe)$/.test(command);
  report(opener ? { opened: args.at(-1) } : { spawned: command });
  return realSpawn(opener ? process.execPath : '/e2e-no-such-program', opener ? ['-e', ''] : []);
}) as typeof processes.spawn;
processes.execFile = ((command: string, ...rest: unknown[]) => {
  if (isFake(command)) return realExecFile(command, ...(rest as [string[], object]));
  if (isGit(command, rest[0]))
    return realExecFile(command, toLocal(rest[0] as string[]), ...(rest.slice(1) as [object]));
  const done = rest.findLast((value) => typeof value === 'function') as (
    error: Error | null,
    result?: object,
  ) => void;
  // The calendar scripts are answered by a fake and never run.
  const calendar = process.env.E2E_CALENDAR;
  if (calendar && command === '/usr/bin/osascript') {
    const args = rest[0] as string[];
    void realFetch(calendar, {
      method: 'POST',
      body: JSON.stringify({ script: args[3], input: args[5] }),
    })
      .then((response) => response.text())
      .then((stdout) => done(null, { stdout, stderr: '' }), done);
    return undefined;
  }
  report({ spawned: command });
  queueMicrotask(() => done?.(new Error('e2e: no programs')));
  return realSpawn('/e2e-no-such-program').on('error', () => {});
}) as typeof processes.execFile;
syncBuiltinESMExports();
