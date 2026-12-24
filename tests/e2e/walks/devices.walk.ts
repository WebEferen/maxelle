import { addTask } from '../../../packages/core/index.js';
import { fakeCloud } from '../harness/cloud.js';
import { ready } from '../harness/seed.js';
import { walk } from '../harness/walk.js';
import { go, say, signIn, syncCode, synced, syncNow } from './steps.js';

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
