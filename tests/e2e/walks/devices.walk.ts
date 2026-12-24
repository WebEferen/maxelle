import assert from 'node:assert/strict';
import { addTask } from '../../../packages/core/index.js';
import { fakeCloud } from '../harness/cloud.js';
import { ready } from '../harness/seed.js';
import { walk } from '../harness/walk.js';
import { go, openSettings, say, signIn, syncCode, synced, syncNow } from './steps.js';

walk('two computers keep in step through the encrypted copy', async (open) => {
  const cloud = await fakeCloud();
  try {
    const laptop = await open({
      workspace: addTask(ready(), { title: 'Water the plants' }),
      cloud,
    });
    await signIn(laptop, 'ann');
    await synced(laptop.page);
    const code = await syncCode(laptop.page);

    const desk = await open({ workspace: ready(), cloud });
    await signIn(desk, 'ann');
    await desk.page.getByRole('textbox', { name: 'Sync code' }).fill(code);
    await desk.page.getByRole('button', { name: 'Continue' }).click();
    await synced(desk.page);
    await go(desk.page, 'Tasks');
    await desk.page.getByText('Water the plants').first().waitFor();

    await go(desk.page, 'Dashboard');
    await say(desk.page, 'Hello from the desk');
    await desk.page.getByText('Noted.').waitFor();
    await syncNow(desk.page);
    await syncNow(laptop.page);
    await go(laptop.page, 'Conversations');
    await laptop.page.locator('[data-action=room]').first().click();
    await laptop.page.getByRole('log').getByText('Hello from the desk').waitFor();
  } finally {
    await cloud.close();
  }
});

walk('without the sync code, the person is told so and can start again here', async (open) => {
  const cloud = await fakeCloud();
  try {
    const old = await open({ workspace: ready(), cloud });
    await signIn(old, 'ann');
    await synced(old.page);
    const before = await syncCode(old.page);

    const desk = await open({ workspace: ready(), cloud });
    const { page } = desk;
    await signIn(desk, 'ann');
    await page.getByText('Enter your sync code', { exact: true }).waitFor();
    await page.getByText('Enter your sync code under Account and sync to use it.').waitFor();
    await go(page, 'Documents');
    await page.getByText(/until you enter your sync code/).waitFor();

    await openSettings(page);
    await page.getByRole('button', { name: 'Delete the synced copy' }).click();
    await page.getByRole('dialog').getByText('You stay signed in', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Delete the copy' }).click();
    await synced(page);
    assert.notEqual(await syncCode(page), before);
    await page.getByText('Open it to sign in to websites.', { exact: false }).waitFor();
  } finally {
    await cloud.close();
  }
});
