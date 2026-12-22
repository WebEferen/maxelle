import { build } from 'esbuild';
import { cp, mkdir, rename, rm, mkdtemp, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const project = fileURLToPath(new URL('../', import.meta.url));
const desktop = join(project, 'apps/desktop');
export async function buildFrontend() {
  const dist = join(desktop, 'dist');
  const staged = await mkdtemp(join(desktop, '.ui-build-'));
  const ui = join(desktop, 'ui');
  try {
    for (const name of await readdir(ui)) {
      if (name === 'assets' || name.endsWith('.html') || name.endsWith('.css')) {
        await cp(join(ui, name), join(staged, name), { recursive: true });
      }
    }
    await mkdir(join(staged, 'design-system'), { recursive: true });
    await cp(
      join(project, 'packages/design-system/controls.css'),
      join(staged, 'design-system/controls.css'),
    );
    await build({
      entryPoints: [join(ui, 'app.ts'), join(ui, 'banner.ts'), join(ui, 'focus-window.ts')],
      outdir: staged,
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      tsconfig: join(project, 'tsconfig.json'),
      loader: { '.wasm': 'binary' },
    });
    await rm(dist, { recursive: true, force: true });
    await rename(staged, dist);
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
  return dist;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  console.log('Frontend:', await buildFrontend());
}
