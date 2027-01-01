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
      entryPoints: ['app', 'banner', 'edge', 'focus-window', 'guide'].map((name) =>
        join(ui, name + '.ts'),
      ),
      outdir: staged,
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      tsconfig: join(project, 'tsconfig.json'),
      loader: { '.wasm': 'binary' },
      // Reading and making documents loads only when somebody needs it.
      splitting: true,
    });
    const pdf = fileURLToPath(new URL('.', import.meta.resolve('pdfjs-dist/package.json')));
    await mkdir(join(staged, 'pdf'));
    await cp(join(pdf, 'legacy/build/pdf.worker.min.mjs'), join(staged, 'pdf/worker.js'));
    for (const name of await readdir(join(pdf, 'wasm')))
      if (!name.includes('quickjs')) await cp(join(pdf, 'wasm', name), join(staged, 'pdf', name));
    const word = join(project, 'node_modules/@docx-editor.dev');
    await cp(join(word, 'core/dist/editor.css'), join(staged, 'writer.css'));
    await cp(join(word, 'core/dist/harfbuzz.wasm'), join(staged, 'harfbuzz.wasm'));
    for (const name of await readdir(join(word, 'fonts/assets')))
      await cp(join(word, 'fonts/assets', name), join(staged, 'assets', name));
    const calc = join(project, 'node_modules/@ironcalc/wasm');
    await cp(join(calc, 'wasm_bg.wasm'), join(staged, 'ironcalc.wasm'));
    await mkdir(join(staged, 'licenses'));
    for (const name of ['LICENSE-MIT', 'LICENSE-Apache-2.0', 'THIRD-PARTY-NOTICES.md'])
      await cp(
        join(calc, name),
        join(staged, 'licenses', `ironcalc-${name.replace('.md', '')}.txt`),
      );
    for (const name of ['core', 'fonts']) {
      const own = `docx-editor-${name}`;
      await cp(join(word, name, 'LICENSE'), join(staged, 'licenses', own + '.txt'));
      await cp(
        join(word, name, 'THIRD_PARTY_NOTICES.md'),
        join(staged, 'licenses', own + '-notices.txt'),
      );
      await cp(join(word, name, 'licenses'), join(staged, 'licenses', own), { recursive: true });
    }
    for (const name of ['pdfjs-dist', 'pdfmake', 'marked', 'fflate']) {
      const source = join(project, 'node_modules', name);
      const file = (await readdir(source)).find((entry) => /^licen[cs]e/i.test(entry));
      if (file) await cp(join(source, file), join(staged, 'licenses', name + '.txt'));
    }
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
