import assert from 'node:assert/strict';
import { fakeCloud } from '../harness/cloud.js';
import { waitFor, walk } from '../harness/walk.js';
import { ready } from '../harness/seed.js';
import { newDocument, openSettings, signIn } from './steps.js';

walk('sign in with a document already here, sync, stay signed in, sign out', async (open) => {
  const cloud = await fakeCloud();
  try {
    const app = await open({ workspace: ready(), cloud });
    const { page } = app;
    // A document that exists before the first sync once signed the person out (4562b42).
    await newDocument(page, 'Text');
    await signIn(app, 'ann');
    await page.getByText(/^Synced (just )?now\./).waitFor();
    await waitFor(() => cloud.files.size > 0, 'The document never reached the storage.');
    await page.getByRole('button', { name: 'Sync now' }).click();
    await page.getByText(/^Synced (just )?now\./).waitFor();
    assert.ok(await page.getByRole('button', { name: 'Show code' }).isVisible());

    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('button', { name: 'Continue with Google' }).waitFor();
    assert.equal(cloud.auth.sessionsOf('ann'), 0);
    await openSettings(page);
    assert.equal(app.workspace().documents?.length, 1, 'Signing out keeps what is here.');
  } finally {
    await cloud.close();
  }
});
