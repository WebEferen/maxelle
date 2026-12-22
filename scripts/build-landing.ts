import { build } from 'esbuild';
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { mediaFiles, renderLanding } from '../apps/landing/render.ts';
import { roadmap } from '../apps/landing/roadmap.ts';

const project = fileURLToPath(new URL('../', import.meta.url));
const landing = join(project, 'apps/landing');
const desktopAssets = join(project, 'apps/desktop/ui/assets');
const copies = {
  'styles.css': join(landing, 'styles.css'),
  'controls.css': join(project, 'packages/design-system/controls.css'),
  'assets/fonts': join(desktopAssets, 'fonts'),
  'assets/maxelle.svg': join(desktopAssets, 'maxelle.svg'),
  'assets/mira.svg': join(desktopAssets, 'mira.svg'),
  'assets/maxelle-icon.png': join(desktopAssets, 'maxelle-avatar.png'),
  'assets/maxelle-face.png': join(project, 'docs/brand/maxelle-avatar.png'),
};

export async function buildLanding() {
  const dist = join(landing, 'dist');
  const staged = await mkdtemp(join(landing, '.landing-build-'));
  try {
    await mkdir(join(staged, 'assets'), { recursive: true });
    await mkdir(join(staged, 'media'), { recursive: true });
    for (const [target, source] of Object.entries(copies)) {
      await cp(source, join(staged, target), { recursive: true });
    }
    const media = new Set<string>();
    for (const name of mediaFiles) {
      const source = join(landing, 'media', name);
      if (await stat(source).catch(() => null)) {
        await cp(source, join(staged, 'media', name));
        media.add(name);
      }
    }
    const template = await readFile(join(landing, 'index.html'), 'utf8');
    await writeFile(join(staged, 'index.html'), renderLanding(template, media, roadmap));
    await build({
      entryPoints: [join(landing, 'main.ts')],
      outfile: join(staged, 'main.js'),
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'es2022',
      tsconfig: join(project, 'tsconfig.json'),
    });
    await rm(dist, { recursive: true, force: true });
    await rename(staged, dist);
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
  return dist;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  console.log('Landing:', await buildLanding());
}
