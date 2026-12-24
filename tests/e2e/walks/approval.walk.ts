import assert from 'node:assert/strict';
import { fakeCloud } from '../harness/cloud.js';
import { planning } from '../harness/model.js';
import { phone } from '../harness/phone.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { go, openSettings, say, signIn, syncCode, synced, syncNow } from './steps.js';

const mailed = { to: 'bob@example.com', subject: 'Keys', body: 'They are at the desk.' };

walk('an approval from a phone is carried out once', async (open) => {
  const cloud = await fakeCloud();
  try {
    const app = await open({ workspace: ready(), cloud, mail: true });
    const { page, model, mail } = app;
    model.on((asked) => {
      if (!asked.last.includes('Mail Bob')) return undefined;
      return planning(asked)
        ? {
            text: JSON.stringify({
              action: 'prepare',
              connector: 'mail',
              tool: 'send_mail',
              arguments: mailed,
            }),
          }
        : { text: 'The mail is ready.' };
    });
    await signIn(app, 'ann');
    await synced(page);
    const code = await syncCode(page);
    await page.getByRole('button', { name: 'Add a phone' }).click();
    await page.getByRole('button', { name: 'Show the code' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('Enter it manually').click();
    const approval = await dialog.locator('.cloud-code').innerText();
    await dialog.getByRole('button', { name: 'Close' }).click();

    await go(page, 'Dashboard');
    await say(page, 'Mail Bob about the keys');
    await page.getByText('The mail is ready.').waitFor();
    await syncNow(page);
    const mobile = await phone(cloud, 'ann', code, approval);
    const decision = await mobile.answer('change');
    await syncNow(page);
    await waitFor(() => mail.sent.length === 1, 'The approval was not carried out.');
    assert.deepEqual(mail.sent[0], mailed);
    await waitFor(async () => !(await mobile.waiting()).length, 'The card still waits.');

    await mobile.repeat(decision);
    await openSettings(page);
    await syncNow(page);
    await waitFor(async () => {
      await mobile.sync();
      return !app.workspace().decisions?.some(({ state }) => state === 'waiting');
    }, 'The repeated answer was not judged.');
    assert.equal(mail.sent.length, 1);
  } finally {
    await cloud.close();
  }
});
