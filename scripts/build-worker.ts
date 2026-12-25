/** Packs Maxelle for the cloud: its program, the runtime and the window, in one file. */
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFrontend } from './build.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
export const workerFile = join(root, 'apps/landing/computer/worker.tgz');

/** Sign-ins, voices and models of a computer have no place there, so they stay out. */
const left = [
  '@anthropic-ai/claude-agent-sdk',
  '@openai/codex-sdk',
  'onnxruntime-node',
  'sherpa-onnx-node',
  'playwright-core',
];

export async function buildWorker(outfile = workerFile): Promise<string> {
  const ui = await buildFrontend();
  const staged = await mkdtemp(join(tmpdir(), 'maxelle-worker-'));
  try {
    const entries = {
      worker: 'packages/cloud-computer/worker.ts',
      runtime: 'packages/runtime/server.ts',
    };
    for (const [name, entry] of Object.entries(entries))
      await build({
        entryPoints: [join(root, entry)],
        outfile: join(staged, name + '.mjs'),
        bundle: true,
        format: 'esm',
        platform: 'node',
        target: 'node22',
        tsconfig: join(root, 'tsconfig.json'),
        external: left,
        banner: {
          js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
        },
      });
    const { app } = JSON.parse(
      await readFile(join(root, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'),
    ) as { app: { security: { csp: string } } };
    await writeFile(join(staged, 'csp.txt'), app.security.csp);
    // The engine reads this from the folder it runs in.
    await cp(
      fileURLToPath(new URL('engine.wasm', import.meta.resolve('@maxelle/emotion'))),
      join(staged, 'engine.wasm'),
    );
    await cp(ui, join(staged, 'ui'), { recursive: true });
    await mkdir(join(outfile, '..'), { recursive: true });
    const packed = spawnSync('tar', ['czf', outfile, '-C', staged, '.'], {
      stdio: 'inherit',
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    if (packed.status !== 0) throw new Error('Packing did not work.');
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
  return outfile;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = await buildWorker();
  console.log('Worker:', file, Math.round((await stat(file)).size / 1024), 'KB');
}
