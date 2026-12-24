import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

// Resolve these through Node's workspace package exports, outside the TS aliases
// used by the desktop bundler. This detects missing files and transitive imports.
const publicModules = {
  '@maxelle/core': 'createWorkspace',
  '@maxelle/core/rules': 'applyIssueInbox',
  '@maxelle/design-system': 'installControls',
  '@maxelle/providers': 'createRegistry',
  '@maxelle/providers/registry': 'validateTurn',
  '@maxelle/providers/catalog': 'providerDescriptors',
  '@maxelle/providers/api': 'openaiAdapter',
  '@maxelle/providers/agents': 'codexAdapter',
  '@maxelle/integrations': 'startServer',
  '@maxelle/integrations/contracts': 'isConnectorKind',
  '@maxelle/integrations/catalog': 'createConnectorRegistry',
};
for (const [specifier, symbol] of Object.entries(publicModules)) {
  const entry = import.meta.resolve(specifier);
  assert.match(new URL(entry).pathname, /\/dist\/[^/]+\.js$/, specifier);
  const namespace: unknown = await import(specifier);
  assert.ok(typeof namespace === 'object' && namespace !== null && symbol in namespace, specifier);
}
assert.ok(
  (await stat(fileURLToPath(import.meta.resolve('@maxelle/design-system/controls.css')))).isFile(),
);

const tests: string[] = [];
async function discover(source: string, emitted: string): Promise<void> {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || ['node_modules', 'dist', 'assets'].includes(entry.name))
      continue;
    if (entry.isDirectory()) await discover(join(source, entry.name), join(emitted, entry.name));
    else if (entry.isFile() && entry.name.endsWith('.test.ts')) {
      tests.push(join(emitted, entry.name.replace(/\.ts$/, '.js')));
    }
  }
}
for (const directory of [
  'packages',
  'apps/desktop/ui',
  'apps/landing',
  'apps/mobile/src/logic',
  'scripts',
  'tests',
]) {
  await discover(join(root, directory), join(root, '.build', directory));
}
assert.ok(tests.length, 'No TypeScript tests found.');
// The time limit fails a test, but only the forced exit ends a file that still holds something open.
const result = spawnSync(
  process.execPath,
  ['--test', '--test-timeout=120000', '--test-force-exit', ...tests.sort()],
  { stdio: 'inherit' },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
