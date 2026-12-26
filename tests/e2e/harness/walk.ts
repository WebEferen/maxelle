import type { Locator } from 'playwright';
/** A walk through the app as a test. It may open several computers, and each one is closed. */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { closeBrowser, openApp, type App, type Options } from './app.js';

/** Where the pictures of a failed test go. */
export const failures = fileURLToPath(new URL('../../../e2e-failures/', import.meta.url));

after(closeBrowser);

export type Open = (options?: Options) => Promise<App>;

export function walk(
  title: string,
  steps: (open: Open) => Promise<void>,
  /** Why it does not run now. */
  skip?: string | false,
): void {
  test(title, { skip: skip || false }, async () => {
    const apps: App[] = [];
    let failed = true;
    try {
      await steps(async (options) => {
        const app = await openApp(options);
        apps.push(app);
        return app;
      });
      for (const app of apps) assert.deepEqual(app.errors, [], 'Errors on the console.');
      failed = false;
    } finally {
      await mkdir(failures, { recursive: true });
      const name = title.replace(/\W+/g, '-').toLowerCase();
      const closed = await Promise.allSettled(
        apps.map(async (app, at) => {
          if (failed) {
            await app.page.screenshot({ path: `${failures}${name}-${at + 1}.png` });
            console.log(app.errors, app.runtime.log());
          }
          await app.close();
        }),
      );
      // A failed walk keeps its own error.
      const broke = closed.find((result) => result.status === 'rejected');
      if (broke && !failed) throw broke.reason;
    }
  });
}

/** For what the window cannot show, such as what arrived at a fake. */
export async function waitFor(done: () => boolean | Promise<boolean>, why: string): Promise<void> {
  for (const until = Date.now() + 30_000; !(await done()); ) {
    assert.ok(Date.now() < until, why);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Waits until this has faded in: half of a sheet has no contrast. */
export async function shown(words: Locator): Promise<void> {
  await words.waitFor();
  await waitFor(
    () =>
      words.evaluate((node) => {
        for (let at: Element | null = node; at; at = at.parentElement)
          if (Number(getComputedStyle(at).opacity) < 1) return false;
        return true;
      }),
    'It did not open fully.',
  );
}
