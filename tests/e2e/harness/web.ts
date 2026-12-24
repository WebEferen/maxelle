/** The built window of the app, served with the content security policy of the real one. */
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './serve.js';

const desktop = fileURLToPath(new URL('../../../../apps/desktop/', import.meta.url));
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

export async function serveWindow() {
  const config = JSON.parse(await readFile(join(desktop, 'src-tauri/tauri.conf.json'), 'utf8')) as {
    app: { security: { csp: string | Record<string, string> } };
  };
  const { csp } = config.app.security;
  const policy =
    typeof csp === 'string'
      ? csp
      : Object.entries(csp)
          .map(([name, value]) => `${name} ${value}`)
          .join('; ');
  return serve(async (request, _body, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url!, 'http://x').pathname));
    const file = join(desktop, 'dist', path === '/' ? 'index.html' : path);
    const data = await readFile(file).catch(() => undefined);
    if (!data) {
      console.log('404', path);
      return response.writeHead(404).end();
    }
    response.writeHead(200, {
      'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'Content-Security-Policy': policy,
    });
    response.end(data);
  });
}
