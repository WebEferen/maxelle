/** Bundles the program of the cloud computer into one file the service sends into the sandbox. */
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const programFile = fileURLToPath(
  new URL('../apps/landing/computer/program.mjs', import.meta.url),
);

export async function buildComputer(outfile = programFile): Promise<string> {
  await build({
    entryPoints: [fileURLToPath(new URL('../packages/cloud-computer/main.ts', import.meta.url))],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    loader: {
      '.py': 'text',
      '.sh': 'text',
      '.jpg': 'binary',
      // The dock's settings and the command that asks for the browser have no ending.
      '': 'text',
    },
    // Sent into the computer as it is, and run there by itself.
    plugins: [
      {
        name: 'code-agent',
        setup: (plugin) =>
          plugin.onLoad({ filter: /code-agent\.mjs$/ }, async (file) => ({
            contents: await readFile(file.path, 'utf8'),
            loader: 'text',
          })),
      },
    ],
    // ws is written for require.
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
  });
  return outfile;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  console.log('Cloud computer program:', await buildComputer());
