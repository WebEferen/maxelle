import { execFile } from 'node:child_process';
import { searchFolders } from '../integrations/local.js';
import { findProgram } from './sandbox.js';

const nowhere = process.platform === 'win32' ? 'NUL' : '/dev/null';

/**
 * A project's configuration can name programs: hooks, a file system monitor, filters, aliases,
 * transports. The commands used here run no filter and no alias, and the rest is switched off.
 */
const hardened = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  `core.hooksPath=${nowhere}`,
  '-c',
  'core.untrackedCache=false',
  '-c',
  'protocol.allow=never',
  '-c',
  'submodule.recurse=false',
];

export function git(
  args: string[],
  {
    cwd,
    own = false,
    extra = {},
    timeout = 60_000,
    signal,
  }: {
    cwd: string;
    own?: boolean;
    extra?: Record<string, string>;
    timeout?: number;
    signal?: AbortSignal;
  },
): Promise<string> {
  // This one runs without a sandbox, so never a program from the project.
  const program = findProgram('git', cwd, searchFolders());
  if (!program) return Promise.reject(new Error('git was not found.'));
  const env: Record<string, string> = {
    PATH: searchFolders().join(process.platform === 'win32' ? ';' : ':'),
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    // The app's own store for ignore rules reads nobody's settings.
    ...(own ? { GIT_CONFIG_GLOBAL: nowhere, GIT_CONFIG_NOSYSTEM: '1' } : {}),
  };
  for (const name of ['HOME', 'USERPROFILE', 'SystemRoot', 'TMPDIR', 'TEMP']) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  Object.assign(env, extra);
  return new Promise((resolve, reject) => {
    execFile(
      program,
      [...hardened, ...args],
      { cwd, env, windowsHide: true, timeout, signal, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}
