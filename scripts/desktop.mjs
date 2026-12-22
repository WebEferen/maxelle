import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildFrontend } from './build.mjs';

const mode = process.argv[2];
if (!['dev', 'build'].includes(mode)) throw new Error('Choose dev or build.');
const manifest = new URL('../apps/desktop/.runtime/prepared.json', import.meta.url);
let staged;
try { staged = JSON.parse(await readFile(manifest, 'utf8')); } catch { /* No staged runtime yet. */ }
if (!staged?.dependenciesInstalled || staged.platform !== process.platform || staged.arch !== process.arch) {
  console.error('Run npm run runtime:prepare on this machine first.');
  process.exit(1);
}
await buildFrontend();
const desktop = fileURLToPath(new URL('../apps/desktop/', import.meta.url));
const proc = spawn('cargo', ['tauri', mode, ...process.argv.slice(3)], { cwd: desktop, stdio: 'inherit' });
proc.on('error', () => {
  console.error('Install Rust and Tauri CLI, as described in README.md.');
  process.exitCode = 1;
});
proc.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
