import { build } from 'esbuild';
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import {
  mediaFiles,
  renderBilling,
  renderChangelog,
  renderLanding,
  renderMissing,
  renderPage,
  siteFiles,
  type Service,
} from '../apps/landing/render.ts';
import { operator, pages as textPages } from '../apps/landing/pages.ts';
import { publicReleases } from '../apps/landing/releases.ts';
import { buildComputer } from './build-computer.ts';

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
  'og.png': join(landing, 'og.png'),
  'favicon.ico': join(project, 'apps/desktop/src-tauri/icons/icon.ico'),
  'apple-touch-icon.png': join(landing, 'apple-touch-icon.png'),
  'icon-512.png': join(project, 'apps/desktop/src-tauri/icons/icon.png'),
};

/** The catalogue of the app, so the page never names a service the app does not have. */
async function services(folder: string): Promise<Service[]> {
  const outfile = join(folder, 'catalog.mjs');
  await build({
    entryPoints: [join(project, 'packages/integrations/catalog.ts')],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
  });
  const { createConnectorRegistry } = (await import(pathToFileURL(outfile).href)) as {
    createConnectorRegistry(manifests: [], guide: string): { catalog: Service[] };
  };
  await rm(outfile);
  return createConnectorRegistry([], '').catalog;
}

export async function buildLanding() {
  await buildComputer();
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
    const releases = await publicReleases().catch((error: unknown) => {
      // On Vercel the page would silently lose its downloads, so the old one stays up instead.
      if (process.env.VERCEL) throw error;
      console.warn('No releases:', error instanceof Error ? error.message : error);
      return [];
    });
    const pages: Record<string, string> = {
      'index.html': renderLanding(template, media, await services(staged), releases[0]),
      '404.html': renderMissing(),
      'billing.html': renderBilling(),
      ...(releases.length ? { 'changelog.html': renderChangelog(releases) } : {}),
      ...Object.fromEntries(
        textPages(operator).map((page) => [
          page.path + '.html',
          renderPage(page, releases.length > 0),
        ]),
      ),
      ...siteFiles(releases.length > 0, new Date().toISOString().slice(0, 10)),
    };
    // Vercel serves these two, so they exist only on the site itself.
    const visits = process.env.VERCEL
      ? ['insights', 'speed-insights']
          .map((name) => `<script defer src="/_vercel/${name}/script.js"></script>`)
          .join('')
      : '';
    for (const [name, text] of Object.entries(pages))
      await writeFile(
        join(staged, name),
        name.endsWith('.html') ? text.replace('</head>', visits + '</head>') : text,
      );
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
