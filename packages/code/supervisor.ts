/**
 * Runs one command and ends it with everything it started. Its input is a pipe from the runtime,
 * so it learns of the runtime's end however that came, even by a kill it could not handle.
 */
import { spawn, spawnSync } from 'node:child_process';
import { win32 } from 'node:path';

const { join } = win32;

const { command, args, cwd, env } = JSON.parse(process.argv[2] ?? '{}') as {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
};
const windows = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
const started = Date.now();
const child = spawn(command, args, {
  cwd,
  env,
  detached: process.platform !== 'win32',
  windowsHide: true,
  stdio: ['ignore', 'inherit', 'inherit'],
});
/**
 * Windows has no groups, and `taskkill /t` misses what a program started while it was being ended.
 * This looks again until nothing new appears. An id may have belonged to another program before,
 * so only what started after this one counts.
 */
const sweep = (root: number) => `$known = @{ ${root} = $true }
$since = [DateTimeOffset]::FromUnixTimeMilliseconds(${started - 1000}).LocalDateTime
for ($round = 0; $round -lt 8; $round++) {
  $all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, CreationDate | Where-Object { $_.CreationDate -ge $since })
  do {
    $more = $false
    foreach ($one in $all) {
      if ($known[[int]$one.ParentProcessId] -and -not $known[[int]$one.ProcessId]) { $known[[int]$one.ProcessId] = $true; $more = $true }
    }
  } while ($more)
  $left = @($all | Where-Object { $known[[int]$_.ProcessId] })
  if ($left.Count -eq 0) { break }
  foreach ($one in $left) { Stop-Process -Id $one.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 100
}`;
function kill(signal: NodeJS.Signals): void {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32')
      spawnSync(
        join(windows, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-Command', sweep(child.pid)],
        { windowsHide: true, stdio: 'ignore', timeout: 15_000 },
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
  // There it has ended everything already.
  if (process.platform === 'win32') process.exit(143);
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
