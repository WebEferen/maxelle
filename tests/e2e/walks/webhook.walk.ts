import { createHmac } from 'node:crypto';
import assert from 'node:assert/strict';
import { fakeCloud } from '../harness/cloud.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { go, signIn, synced, syncNow } from './steps.js';

walk('a webhook through maxelle.ai turns a new issue into a task', async (open) => {
  const cloud = await fakeCloud();
  try {
    const app = await open({ workspace: ready(), cloud });
    const { page } = app;
    await signIn(app, 'ann');
    await synced(page);
    await go(page, 'Integrations');
    await page.getByRole('button', { name: 'Webhooks' }).click();
    await page.getByRole('button', { name: 'Add GitHub webhooks' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Install' }).click();
    const address = await dialog.locator('.hook-address code').innerText();
    const secret = await dialog.getByLabel('Signing secret · shown once').inputValue();
    await dialog.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: /Assign an agent/ }).click();
    await dialog.getByRole('button', { name: 'Turn on' }).click();

    const body = JSON.stringify({
      action: 'opened',
      repository: { full_name: 'ann/garden' },
      issue: {
        number: 7,
        title: 'The gate sticks',
        body: 'Since Monday.',
        html_url: 'https://github.com/ann/garden/issues/7',
      },
    });
    const headers = (with_: string) => ({
      'content-type': 'application/json',
      'x-github-event': 'issues',
      'x-github-delivery': 'd-' + with_.slice(0, 8),
      'x-hub-signature-256': 'sha256=' + createHmac('sha256', with_).update(body).digest('hex'),
    });
    // Anyone who knows the address can write to it, so only the signed one may count.
    await cloud.deliver(address, headers('not the secret'), body);
    await cloud.deliver(address, headers(secret), body);
    await syncNow(page);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await waitFor(() => app.workspace().tasks.length > 0, 'The issue did not become a task.');
    assert.equal(app.workspace().tasks.length, 1);
    assert.match(app.workspace().tasks[0]!.title, /ann\/garden|#7/);
  } finally {
    await cloud.close();
  }
});
