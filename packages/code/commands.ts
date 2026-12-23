import { isAbsolute, resolve } from 'node:path';
import { isGitName, within } from './paths.js';

/** What the app decides about a command before anyone is asked. */
export interface Judgement {
  /** Never run, with the reason for the model. */
  refused?: string;
  /** Asked every time, with the network only after a yes. */
  always: string[];
  /** What a yes "for this project" would allow. Missing when it cannot be remembered. */
  rule?: Rule;
}
export interface Rule {
  argv: string[];
  exact: boolean;
}

const never = new Set([
  'sudo',
  'su',
  'doas',
  'login',
  'open',
  'osascript',
  'launchctl',
  'security',
  'sandbox-exec',
]);
const shells = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'cmd', 'powershell', 'pwsh']);
const wrappers = new Set(['env', 'xargs', 'nohup', 'time', 'nice', 'timeout', 'stdbuf']);
const interpreters = new Set(['node', 'python', 'python3', 'ruby', 'perl', 'php', 'deno', 'bun']);
const evalFlag = /^(?:-[a-z]*[ecpr]$|--(?:eval|print|require|import|loader|exec)(?:=|$))/i;
const gitReads = new Set([
  'status',
  'diff',
  'log',
  'show',
  'blame',
  'ls-files',
  'grep',
  'rev-parse',
]);
const remote = new Set(
  'ssh scp sftp rsync nc ncat netcat telnet ftp socat gh glab docker podman kubectl helm terraform aws gcloud az vercel netlify fly flyctl firebase supabase heroku wrangler eas brew apt apt-get dnf yum pacman npx pnpx bunx uvx pipx'.split(
    ' ',
  ),
);
const installs: Record<string, readonly string[]> = {
  npm: 'install i ci add update upgrade publish login adduser exec x create init link audit outdated view info whoami token it install-test'.split(
    ' ',
  ),
  pnpm: 'install i add update up publish login exec dlx create link audit outdated view info import fetch'.split(
    ' ',
  ),
  yarn: 'install add up upgrade publish login npm dlx create link audit outdated info'.split(' '),
  bun: 'install i add update publish create link x outdated'.split(' '),
  pip: ['install', 'download', 'uninstall', 'index', 'search'],
  pip3: ['install', 'download', 'uninstall', 'index', 'search'],
  poetry: ['install', 'add', 'update', 'publish', 'lock'],
  uv: ['add', 'sync', 'pip', 'publish', 'lock', 'tool', 'run'],
  gem: ['install', 'push', 'update', 'fetch'],
  bundle: ['install', 'update', 'add'],
  composer: ['install', 'require', 'update'],
  cargo: ['install', 'add', 'update', 'publish', 'fetch', 'login', 'search'],
  go: ['get', 'install', 'mod'],
  swift: ['package'],
};
const outward = /^(?:deploy|publish|upload|release|push)(?:$|[:_-])/i;
const loopback =
  /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?::\d+)?(?:[/?#]|$)/i;

export const programName = (program: string): string =>
  (program.split(/[\\/]/).at(-1) ?? '').replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();

function outsideDelete(argv: string[], copy: string): boolean {
  if (!['rm', 'rmdir', 'mv', 'unlink', 'shred', 'trash'].includes(programName(argv[0])))
    return false;
  return argv
    .slice(1)
    .filter((value) => !value.startsWith('-'))
    .some(
      (value) =>
        value.startsWith('~') ||
        !within(copy, resolve(copy, value)) ||
        resolve(copy, value) === copy ||
        value.split(/[\\/]/).some(isGitName),
    );
}

function reasonsFor(argv: string[]): string[] {
  const [program = '', ...args] = argv;
  const name = programName(program);
  if (shells.has(name)) {
    // Every word of an inline script is judged like a program of its own.
    const words = args.join(' ').split(/[\s;&|()`$<>"']+/);
    return words.some((word) => remote.has(programName(word)) || /^(?:curl|wget)$/.test(word))
      ? ['It reaches other computers.']
      : words.some((word, at) => installs[programName(word)]?.includes(words[at + 1] ?? ''))
        ? ['It installs or publishes packages.']
        : [];
  }
  if (wrappers.has(name)) {
    const at = args.findIndex((value) => !value.startsWith('-') && !value.includes('='));
    return at < 0 ? [] : reasonsFor(args.slice(at));
  }
  if (name === 'curl' || name === 'wget') {
    const addresses = args.filter((value) => !value.startsWith('-'));
    return addresses.length && addresses.every((value) => loopback.test(value))
      ? []
      : ['It reaches other computers.'];
  }
  if (remote.has(name)) return ['It reaches other computers or downloads something.'];
  const first = args.find((value) => !value.startsWith('-')) ?? '';
  if (installs[name]?.includes(first)) return ['It installs or publishes packages.'];
  if (name === 'yarn' && !first) return ['It installs packages.'];
  if (args.some((value) => outward.test(value))) return ['It may publish or deploy.'];
  return [];
}

function ruleFor(argv: string[]): Rule | undefined {
  const [program = '', first, second] = argv;
  const name = programName(program);
  if (shells.has(name) || wrappers.has(name)) return undefined;
  if (name === 'find' && argv.some((value) => /^-(?:exec|execdir|ok|delete)/.test(value)))
    return undefined;
  if (interpreters.has(name)) {
    if (argv.slice(1).some((value) => evalFlag.test(value))) return undefined;
    if (first === '-m' && second && /^python/.test(name))
      return { argv: [program, first, second], exact: false };
    if (first === '--test' && name === 'node') return { argv: [program, first], exact: false };
    if (!first || first.startsWith('-')) return undefined;
    return { argv: [program, first], exact: false };
  }
  if (!first || first.startsWith('-')) return { argv, exact: true };
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(name) && /^(?:run|run-script)$/.test(first))
    return second && !second.startsWith('-')
      ? { argv: [program, first, second], exact: false }
      : undefined;
  return { argv: [program, first], exact: false };
}

export const deletesOutside = 'It deletes or moves something outside the copy.';

export function judge(argv: string[], copy: string, network: boolean): Judgement {
  const [program = '', ...args] = argv;
  const name = programName(program);
  if (never.has(name)) return { always: [], refused: `${name} is not available here.` };
  if (name === 'git') {
    const at = args.findIndex((value) => !value.startsWith('-'));
    const command = args[at] ?? '';
    // Options before the command can point git elsewhere or make it run a program.
    if (at > 0 || !gitReads.has(command))
      return {
        always: [],
        refused: `Only these git commands are available: ${[...gitReads].join(', ')}. The person commits and pushes.`,
      };
    if (args.some((value) => /^--(?:output|ext-diff|textconv|open-files-in-pager)|^-O/.test(value)))
      return { always: [], refused: 'This git option is not available here.' };
  }
  const always = reasonsFor(argv);
  if (network && !always.length) always.push('It asks for the network.');
  if (outsideDelete(argv, copy)) always.push(deletesOutside);
  const rule = always.length ? undefined : ruleFor(argv);
  return { always, ...(rule ? { rule } : {}) };
}

export function matches(rule: Rule, argv: string[]): boolean {
  if (argv.length < rule.argv.length || (rule.exact && argv.length !== rule.argv.length))
    return false;
  if (!rule.argv.every((value, at) => argv[at] === value)) return false;
  return !(
    interpreters.has(programName(argv[0])) &&
    argv.slice(rule.argv.length).some((value) => evalFlag.test(value))
  );
}

/** A command line the person typed, as arguments. No shell reads it, so nothing of one works. */
export function splitCommand(text: string): string[] {
  const argv: string[] = [];
  let word = '';
  let quote = '';
  let started = false;
  for (const char of text.trim()) {
    if (quote) {
      if (char === quote) quote = '';
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) argv.push(word);
      word = '';
      started = false;
    } else if ('|&;<>`'.includes(char)) {
      throw new Error('Write one command without pipes or "&&". Put longer checks in a script.');
    } else {
      word += char;
      started = true;
    }
  }
  if (quote) throw new Error('A quote in the command is not closed.');
  if (started) argv.push(word);
  return argv;
}

/** The command as a person reads it. */
export const showCommand = (argv: readonly string[]): string =>
  argv.map((value) => (/^[\w./:=@,+-]+$/.test(value) ? value : JSON.stringify(value))).join(' ');

export const isProgramPath = (program: string): boolean =>
  program.includes('/') || isAbsolute(program);
