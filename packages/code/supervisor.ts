/**
 * Runs one command and ends it with everything it started. Its input is a pipe from the runtime,
 * so it learns of the runtime's end however that came, even by a kill it could not handle.
 */
import { spawn, spawnSync } from 'node:child_process';
import { win32 } from 'node:path';

const { command, args, cwd, env } = JSON.parse(process.argv[2] ?? '{}') as {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
};
const child = spawn(command, args, {
  cwd,
  env,
  detached: process.platform !== 'win32',
  windowsHide: true,
  stdio: ['ignore', 'inherit', 'inherit'],
});
function kill(signal: NodeJS.Signals): void {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32')
      spawnSync(
        win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
        ['/pid', String(child.pid), '/t', '/f'],
        { windowsHide: true, stdio: 'ignore', timeout: 2000 },
      );
    else process.kill(-child.pid, signal);
  } catch {
    /* Already gone. */
  }
}
let ending = false;
function end(): void {
  if (ending) return;
  ending = true;
  kill('SIGTERM');
  setTimeout(() => {
    kill('SIGKILL');
    process.exit(143);
  }, 400);
}
process.stdin.on('end', end).on('close', end).on('error', end).resume();
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, end);
child.on('error', () => {
  process.stderr.write('The program could not be started.\n', () => process.exit(127));
});
child.on('exit', (code) => {
  // Whatever it left running goes with it.
  kill('SIGKILL');
  process.exit(code ?? 1);
});
