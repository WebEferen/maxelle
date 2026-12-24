/**
 * Builds the page the phone app edits documents in: one file with the editors of the desktop, their
 * styles, fonts and engines, under a policy that lets it load nothing.
 */
import { build, type Plugin } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
/**
 * The page makes no PDF and reads none. Those engines come in only because the desktop keeps them
 * beside the way it reads plain text.
 */
const withoutPdf: Plugin = {
  name: 'without-pdf',
  setup(made) {
    made.onResolve({ filter: /^(pdfmake|pdfjs-dist)\// }, ({ path }) => ({
      path,
      namespace: 'none',
    }));
    made.onLoad({ filter: /./, namespace: 'none' }, () => ({
      contents:
        'export default { addVirtualFileSystem() {} };' +
        'export const getDocument = undefined; export const GlobalWorkerOptions = {};',
    }));
  },
};
export const editorPage = join(project, 'apps/mobile/assets/editor/editor.html');

export async function buildPhoneEditor(out = editorPage): Promise<string> {
  const source = join(project, 'apps/mobile/editor');
  const shared = {
    bundle: true,
    write: false,
    minify: true,
    target: 'es2022',
    tsconfig: join(project, 'tsconfig.json'),
  } as const;
  const [code, styles] = await Promise.all([
    build({
      ...shared,
      entryPoints: [join(source, 'page.ts')],
      // The text engine waits at the top of its module.
      format: 'esm',
      platform: 'browser',
      plugins: [withoutPdf],
      loader: { '.wasm': 'binary' },
      // The engines name their files by where the module is. They are found by name alone.
      define: { 'import.meta.url': '"https://editor.invalid/assets/page.js"' },
      logOverride: { 'empty-import-meta': 'silent' },
    }),
    build({
      ...shared,
      entryPoints: [join(source, 'page.css')],
      loader: { '.ttf': 'dataurl', '.otf': 'dataurl', '.woff2': 'dataurl', '.svg': 'dataurl' },
    }),
  ]);
  const word = join(project, 'node_modules/@docx-editor.dev');
  const calc = join(project, 'node_modules/@ironcalc/wasm');
  const files = new Map<string, string>([
    ['harfbuzz.wasm', join(word, 'core/dist/harfbuzz.wasm')],
    ['ironcalc.wasm', join(calc, 'wasm_bg.wasm')],
  ]);
  for (const folder of [join(word, 'fonts/assets'), join(project, 'apps/desktop/ui/assets/fonts')])
    for (const name of await readdir(folder))
      if (/\.(ttf|otf|woff2?)$/.test(name)) files.set(name, join(folder, name));
  let held = '';
  for (const [name, path] of [...files].sort(([a], [b]) => a.localeCompare(b)))
    held += `<script type="application/octet-stream" data-file="${name}">${(await readFile(path)).toString('base64')}</script>\n`;
  let licenses = '';
  for (const path of [
    join(word, 'core/LICENSE'),
    join(word, 'core/THIRD_PARTY_NOTICES.md'),
    join(word, 'fonts/LICENSE'),
    join(word, 'fonts/THIRD_PARTY_NOTICES.md'),
    join(calc, 'LICENSE-MIT'),
    join(calc, 'THIRD-PARTY-NOTICES.md'),
    join(project, 'node_modules/marked/LICENSE'),
    join(project, 'node_modules/fflate/LICENSE'),
  ])
    licenses += await readFile(path, 'utf8');

  const script = code.outputFiles[0]!.text.replace(/<\/script/gi, '<\\/script');
  const style = styles.outputFiles[0]!.text.replace(/<\/style/gi, '<\\/style');
  const digest = createHash('sha256').update(script).digest('base64');
  const policy = [
    "default-src 'none'",
    `script-src 'sha256-${digest}' 'wasm-unsafe-eval'`,
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data: blob:',
    'connect-src data: blob:',
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>Editor</title>
<style>${style}</style>
</head>
<body data-print-view>
<section id="document-pane" aria-label="Document"></section>
<template id="licenses">${licenses.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</template>
${held}<script type="module">${script}</script>
</body>
</html>
`;
  await mkdir(dirname(out), { recursive: true });
  const staged = `${out}.${process.pid}`;
  await writeFile(staged, page);
  await rename(staged, out);
  return out;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  console.log('Phone editor:', await buildPhoneEditor());
}
