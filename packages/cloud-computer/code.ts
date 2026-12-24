// Sets up the user of Code and the walls around it. Anything that cannot be set up leaves Code, or
// the network of its commands, turned off.
import { execFile, spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import agent from './desktop/code-agent.mjs';
import { home, person } from './install.js';
import type { CodeHost } from './server.js';

export const coder = 'maxelle-code';
const script = '/opt/maxelle/code-agent.mjs';
const work = `/home/${coder}/work`;

const sudo = (...args: string[]) =>
  new Promise<void>((resolve, reject) => {
    execFile('sudo', ['-n', ...args], { timeout: 60_000 }, (error) =>
      error ? reject(error) : resolve(),
    );
  });

/**
 * A mount namespace with a /tmp of its own, which hides the sockets of the desktop, and processes
 * of its own, so commands without a network cannot reach into those with one. Then the user.
 * `offline` adds a network namespace with nothing in it but its own loopback.
 */
export function agentCommand(offline: boolean, node = process.execPath): string[] {
  // Also empty to commands: the program with the browser's folder, and the desktop's files.
  const hidden = `for d in ${home} /home/${person}; do [ ! -d $d ] || mount -t tmpfs tmpfs $d || exit; done`;
  const walls =
    `mount -t tmpfs tmpfs /tmp && { ${hidden}; }` + (offline ? ' && ip link set lo up' : '');
  const drop = `setpriv --reuid=${coder} --regid=${coder} --init-groups --reset-env`;
  return [
    'unshare',
    '--mount',
    '--pid',
    '--fork',
    '--mount-proc',
    '--kill-child',
    ...(offline ? ['--net'] : []),
    'sh',
    '-c',
    `${walls} && exec ${drop} -- "$0" "$@"`,
    node,
    script,
    work,
  ];
}

/**
 * Commands with a network still reach nothing on this computer, so not the browser or its proxy,
 * and no private address, which the proxy refuses to the browser too.
 */
export function networkRules(): string[][] {
  const mine = ['-m', 'owner', '--uid-owner', coder];
  const names = ['udp', 'tcp'].map((of) => ['-p', of, '--dport', '53', '-j', 'ACCEPT']);
  const closed = {
    iptables: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '100.64.0.0/10'],
    ip6tables: ['fc00::/7', 'fe80::/10'],
  };
  return Object.entries(closed).flatMap(([tool, ranges]) =>
    [
      ...names,
      ['-o', 'lo', '-j', 'REJECT'],
      ...ranges.map((range) => ['-d', range, '-j', 'REJECT']),
    ].map((rule) => [tool, 'OUTPUT', ...mine, ...rule]),
  );
}

export async function holdCode(): Promise<CodeHost> {
  await sudo('id', coder).catch(() => sudo('useradd', '-m', '-s', '/bin/bash', coder));
  await sudo('chmod', '700', `/home/${coder}`);
  await sudo('install', '-d', '-o', coder, '-g', coder, '-m', '700', work);
  // Root's, so that no command can change what runs next time.
  await writeFile(home + '/code-agent.mjs', agent);
  await sudo('install', '-D', '-m', '644', home + '/code-agent.mjs', script);
  // The browser's sign-ins stay closed to other users.
  await sudo('chmod', '-R', 'o-rwx', home + '/profile').catch(() => {});

  // Without a network of their own, commands would sit beside the browser.
  await sudo(...agentCommand(true).slice(0, -2), '-e', '0');
  let network = true;
  for (const [tool, chain, ...rest] of networkRules())
    await sudo(tool!, '-C', chain!, ...rest)
      .catch(() => sudo(tool!, '-A', chain!, ...rest))
      .catch(() => (network = false));
  return {
    network,
    agent: (online) =>
      spawn('sudo', ['-n', ...agentCommand(!online)], {
        stdio: ['pipe', 'pipe', 'ignore'],
        cwd: '/',
      }),
  };
}
