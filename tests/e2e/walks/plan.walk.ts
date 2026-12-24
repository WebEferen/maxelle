import assert from 'node:assert/strict';
import { fakeCloud } from '../harness/cloud.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { go, newDocument, signIn, synced, syncNow } from './steps.js';

walk('what Basic does not include, and Premium once it is bought', async (open) => {
  const cloud = await fakeCloud();
  cloud.state.plan = 'basic';
  try {
    const app = await open({ workspace: ready(), cloud });
    const { page } = app;
    await newDocument(page, 'Text');
    await signIn(app, 'ann');
    await synced(page);
    await go(page, 'Documents');
    await page.getByRole('button', { name: 'Premium syncs them between your devices' }).waitFor();
    assert.equal(cloud.files.size, 0, 'Basic uploaded a document.');

    await go(page, 'Settings');
    await page.getByRole('button', { name: 'See plans' }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /Premium/ })
      .first()
      .click();
    await waitFor(
      () => app.runtime.opened.includes('https://checkout.stripe.com/c/e2e'),
      'The payment page was not opened.',
    );
    assert.deepEqual(cloud.state.checkouts, [{ step: 'checkout', plan: 'premium' }]);
    await page.keyboard.press('Escape');

    // The documents do not wait for their own turn, five minutes away.
    cloud.state.plan = 'premium';
    await syncNow(page);
    await waitFor(() => cloud.files.size > 0, 'Premium did not upload the document.');

    const passes = cloud.state.passes;
    await syncNow(page);
    await waitFor(() => cloud.state.passes > passes, 'Sync now left the documents for later.');
  } finally {
    await cloud.close();
  }
});
