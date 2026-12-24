import assert from 'node:assert/strict';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { openSettings } from './steps.js';

walk('a new version is found, downloaded and restarted into', async (open) => {
  const app = await open({ workspace: ready() });
  const { page, host } = app;
  const done: string[] = [];
  Object.assign(host.commands, {
    update_check: () => ({
      current: '0.1.0',
      version: '0.2.0',
      notes: 'Search is **faster**.',
      installs: true,
    }),
    update_download: () => (done.push('download'), null),
    update_install: () => (done.push('install'), null),
  });

  await openSettings(page);
  await page.getByRole('button', { name: 'Check now' }).click();
  await page.getByText('Version 0.2.0 is ready. Your work is saved').waitFor();
  await page.getByRole('button', { name: 'Restart to use 0.2.0' }).click();
  const dialog = page.getByRole('dialog', { name: 'Maxelle 0.2.0' });
  await dialog.getByText('faster').waitFor();
  assert.deepEqual(done, ['download']);
  await dialog.getByRole('button', { name: 'Restart now' }).click();
  await waitFor(() => done.includes('install'), 'The new version was not installed.');
});
