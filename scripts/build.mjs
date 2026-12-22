import { cp, mkdir, rename, rm, mkdtemp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const desktop = fileURLToPath(new URL('../apps/desktop/', import.meta.url));
export async function buildFrontend() {
  const dist = join(desktop, 'dist');
  const staged = await mkdtemp(join(desktop, '.ui-build-'));
  try {
    await cp(join(desktop, 'ui'), staged, { recursive: true });
    await mkdir(join(staged, 'core'), { recursive: true });
    await cp(new URL('../packages/core/index.js', import.meta.url), join(staged, 'core/index.js'));
    await cp(new URL('../packages/core/rules.js', import.meta.url), join(staged, 'core/rules.js'));
    await cp(new URL('../packages/providers/catalog.js', import.meta.url), join(staged, 'providers.js'));
    await cp(join(desktop, 'bridge/platform.js'), join(staged, 'platform.js'));
    await rm(dist, { recursive: true, force: true });
    await rename(staged, dist);
  } finally { await rm(staged, { recursive: true, force: true }); }
  return dist;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  console.log('Frontend:', await buildFrontend());
}
