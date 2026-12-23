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

/** In the home folder: keys, tokens, shell settings that export them, other apps and documents. */
const personal = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.config',
  '.azure',
  '.kube',
  '.docker',
  '.netrc',
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  '.pypirc',
  '.gem/credentials',
  '.cargo/credentials',
  '.cargo/credentials.toml',
  '.gitconfig',
  '.git-credentials',
  '.maxelle',
  '.claude',
  '.claude.json',
  '.codex',
  '.zshrc',
  '.zshenv',
  '.zprofile',
  '.zsh_history',
  '.zsh_sessions',
  '.bashrc',
  '.bash_profile',
  '.bash_history',
  '.profile',
  'Library/Application Support',
  'Library/Keychains',
  'Library/Containers',
  'Library/Group Containers',
  'Library/Cookies',
  'Library/Safari',
  'Library/Mail',
  'Library/Messages',
  'Library/Calendars',
  'Library/Preferences',
  'Library/Mobile Documents',
  'Library/CloudStorage',
  'Documents',
  'Desktop',
  'Downloads',
  'Pictures',
  'Movies',
  'Music',
];
/** Loopback services that would be a way around the closed network: this app and a local model. */
const closedPorts = [47831, 11434];

export interface Walls {
  /** The copy of the project. */
  copy: string;
  /** A temporary folder of the task. */
  temp: string;
  /** The person's project. Only its git folder stays readable, for the worktree. */
  project: string;
  /** The app's own data. */
  data: string;
  network: boolean;
  home?: string;
}

/** A sandbox profile for macOS. In these profiles the last rule that matches wins. */
export function profile({ copy, temp, project, data, network, home = homedir() }: Walls): string {
  const at = (path: string) => `(subpath ${JSON.stringify(real(path))})`;
  const exact = (path: string) => `(literal ${JSON.stringify(path)})`;
  const hidden = [
    ...personal.map((name) => join(home, name)),
    data,
    project,
    '/private/tmp',
    '/private/var/folders',
    '/Library/Keychains',
  ];
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(deny file-read* ${hidden.map(at).join(' ')})`,
    // Programs look up the folders above the ones they may read.
    '(allow file-read-metadata)',
    `(allow file-read* ${at(copy)} ${at(temp)} ${at(join(project, '.git'))})`,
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

export function findProgram(program: string, copy: string): string | undefined {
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
  for (const folder of commandFolders(copy))
    for (const name of names) if (usable(join(folder, name))) return join(folder, name);
  return undefined;
}
