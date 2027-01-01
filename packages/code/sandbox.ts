import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { searchFolders } from '../integrations/local.js';
import { isProgramPath } from './commands.js';

export const sandboxProgram = '/usr/bin/sandbox-exec';
export const sandboxed = (platform: NodeJS.Platform = process.platform): boolean =>
  platform === 'darwin' && existsSync(sandboxProgram);

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/** The home folder is closed. Installed tools in it stay readable, so commands can run. */
const toolFolders = [
  '.nvm/versions',
  '.nvm/alias',
  '.volta',
  '.fnm',
  '.asdf',
  '.nodenv',
  '.bun/bin',
  '.bun/install',
  '.deno/bin',
  '.cargo',
  '.rustup',
  '.rbenv',
  '.rvm',
  '.pyenv',
  '.goenv',
  'go/bin',
  'go/pkg',
  'go/src',
  '.sdkman/candidates',
  '.dotnet',
  '.pub-cache/hosted',
  '.gradle/wrapper',
  '.gradle/caches',
  '.m2/repository',
  '.pnpm-store',
  '.local/bin',
  '.local/share/mise/installs',
  '.local/share/fnm',
  '.local/share/uv',
  '.local/share/pnpm',
  'Library/pnpm',
  'Library/Python',
  'Library/Java',
  'Library/Developer/Toolchains',
  'Library/Caches/ms-playwright',
];
/** Among those tools, where they keep what lets them publish. */
const toolSecrets = ['.cargo/credentials', '.cargo/credentials.toml'];
/** Loopback services that would be a way around the closed network: this app and a local model. */
const closedPorts = [47831, 11434];

export interface Walls {
  /** The copy of the project. */
  copy: string;
  /** A temporary folder of the task. */
  temp: string;
  /** The person's project. */
  project: string;
  /** The git folder the copy is a worktree of. It stays readable. */
  git?: string;
  /** The app's own data. */
  data: string;
  network: boolean;
  /** More that a command may not read. */
  closed?: string[];
  home?: string;
}

/** A sandbox profile for macOS. In these profiles the last rule that matches wins. */
export function profile({
  copy,
  temp,
  project,
  git,
  data,
  network,
  closed = [],
  home = homedir(),
}: Walls): string {
  const at = (path: string) => `(subpath ${JSON.stringify(real(path))})`;
  const exact = (path: string) => `(literal ${JSON.stringify(path)})`;
  const hidden = [
    home,
    data,
    project,
    '/private/tmp',
    '/private/var/folders',
    '/Library/Keychains',
    '/Volumes',
    '/Users/Shared',
    ...closed,
  ];
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(deny file-read* ${hidden.map(at).join(' ')})`,
    // Programs look up the folders above the ones they may read.
    '(allow file-read-metadata)',
    `(allow file-read* ${toolFolders.map((name) => at(join(home, name))).join(' ')})`,
    `(deny file-read* ${toolSecrets.map((name) => at(join(home, name))).join(' ')})`,
    `(allow file-read* ${at(copy)} ${at(temp)} ${git ? at(git) : ''})`,
    `(allow file-write* ${at(copy)} ${at(temp)} ${exact('/dev/null')} ${exact('/dev/tty')} ${exact('/dev/dtracehelper')})`,
    `(deny file-write* ${at(join(copy, '.git'))} ${exact(join(real(copy), '.git'))})`,
    ...(network
      ? []
      : [
          '(deny network*)',
          '(allow network-bind (local ip "localhost:*"))',
          '(allow network-inbound (local ip "localhost:*"))',
          '(allow network-outbound (remote ip "localhost:*"))',
          `(allow network-bind (local unix-socket ${at(temp)}))`,
          `(allow network-outbound (remote unix-socket ${at(temp)}))`,
        ]),
    ...closedPorts.map((port) => `(deny network-outbound (remote ip "localhost:${port}"))`),
    // Each of these would let a command act outside its walls through another program.
    '(deny mach-lookup)',
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.notification_center") (global-name "com.apple.system.logger") (global-name "com.apple.logd") (global-name "com.apple.bsd.dirhelper")' +
      (network
        ? ' (global-name "com.apple.SystemConfiguration.configd") (global-name "com.apple.trustd.agent") (global-name "com.apple.dnssd.service"))'
        : ')'),
    ...(network ? ['(allow network-outbound (literal "/private/var/run/mDNSResponder"))'] : []),
    '(deny appleevent-send)',
    '(deny lsopen)',
    '(deny job-creation)',
    '(deny signal)',
    '(allow signal (target same-sandbox))',
    '(deny process-info*)',
    '(allow process-info* (target same-sandbox))',
  ].join('\n');
}

export function commandFolders(copy: string): string[] {
  // The project's own tools come last, so a file made there cannot stand in for a system one.
  return [...searchFolders(), join(copy, 'node_modules', '.bin')];
}

/** Nothing of the app or of the person's shell: only what a program needs to run. */
export function cleanEnvironment(
  copy: string,
  temp: string,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const home = join(temp, 'home');
  const result: Record<string, string> = {
    PATH: commandFolders(copy).join(delimiter),
    HOME: home,
    USERPROFILE: home,
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
    LANG: env.LANG || 'en_US.UTF-8',
    TERM: 'dumb',
    NO_COLOR: '1',
    BROWSER: 'none',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    npm_config_cache: join(temp, 'npm'),
    npm_config_update_notifier: 'false',
  };
  for (const name of ['SystemRoot', 'SystemDrive', 'WINDIR', 'ComSpec', 'PATHEXT'])
    if (env[name] !== undefined) result[name] = env[name];
  // Installed toolchains stay where they are, so commands find them without a home of their own.
  for (const [name, folder] of [
    ['RUSTUP_HOME', '.rustup'],
    ['CARGO_HOME', '.cargo'],
  ] as const) {
    const path = env[name] || join(homedir(), folder);
    if (existsSync(path)) result[name] = path;
  }
  return result;
}

/** The git behind the one in /usr/bin, which looks for it anew each time and may not remember. */
const appleGit = [
  '/Library/Developer/CommandLineTools/usr/bin/git',
  '/Applications/Xcode.app/Contents/Developer/usr/bin/git',
];

export function findProgram(
  program: string,
  copy: string,
  folders = commandFolders(copy),
): string | undefined {
  const usable = (path: string) => {
    try {
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  };
  if (isProgramPath(program)) {
    const path = resolve(copy, program);
    return usable(path) ? path : undefined;
  }
  const names = process.platform === 'win32' ? [program + '.exe', program] : [program];
  for (const folder of folders)
    for (const name of names) {
      const path = join(folder, name);
      if (!usable(path)) continue;
      return path === '/usr/bin/git' ? (appleGit.find(usable) ?? path) : path;
    }
  return undefined;
}
