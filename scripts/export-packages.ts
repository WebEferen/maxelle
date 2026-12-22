import { copyFile, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

/**
 * Make the compiler's JavaScript and declarations available at package-local
 * export paths. Select modules from current sources to avoid stale build files.
 */
async function copyModules(source: string, emitted: string, output: string): Promise<void> {
  const entries = await readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (
        entry.name.startsWith('.') ||
        ['dist', 'node_modules', 'tests', '__tests__', 'fixtures'].includes(entry.name)
      )
        continue;
      await copyModules(
        join(source, entry.name),
        join(emitted, entry.name),
        join(output, entry.name),
      );
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.ts') &&
      !/\.(?:test|spec|d)\.ts$/.test(entry.name)
    ) {
      const stem = entry.name.slice(0, -3);
      await mkdir(output, { recursive: true });
      for (const extension of ['.js', '.d.ts']) {
        await copyFile(join(emitted, stem + extension), join(output, stem + extension));
      }
    }
  }
}

for (const name of ['core', 'design-system', 'integrations', 'providers']) {
  const source = join(root, 'packages', name);
  const staged = await mkdtemp(join(source, '.dist-stage-'));
  const output = join(source, 'dist');
  try {
    await copyModules(source, join(root, '.build', 'packages', name), staged);
    await rm(output, { recursive: true, force: true });
    await rename(staged, output);
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}
