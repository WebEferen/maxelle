import assert from 'node:assert/strict';
import { faults } from '../harness/app.js';
import { fakeCloud } from '../harness/cloud.js';
import { openPhoneWeb } from '../harness/phone-web.js';
import { ready } from '../harness/seed.js';
import { walk } from '../harness/walk.js';
import { signIn, syncCode, synced } from './steps.js';

walk('a reply that looks around opens the maps from a phone', async (open) => {
  const cloud = await fakeCloud();
  try {
    const workspace = ready();
    const createdAt = new Date().toISOString();
    workspace.rooms.push({
      id: 'coffee',
      title: 'Coffee',
      agentIds: ['maxelle'],
      createdAt,
      messages: [
        { id: 'one', role: 'user', agentId: '', text: 'Find cafes near me', createdAt },
        {
          id: 'two',
          role: 'assistant',
          agentId: 'maxelle',
          text: 'Here is what is around you.',
          nearby: { query: 'cafe' },
          createdAt,
        },
      ],
    });
    const app = await open({ workspace, cloud });
    await signIn(app, 'ann');
    await synced(app.page);
    const mobile = await openPhoneWeb(cloud, 'ann', await syncCode(app.page));
    try {
      const { page } = mobile;
      await page.getByRole('button', { name: 'Close' }).click();
      await page.waitForLoadState('networkidle');
      await page.goto(new URL('/chat/coffee', page.url()).href);
      const maps = page.getByRole('button', { name: 'Open in Maps' });
      await maps.waitFor();
      assert.deepEqual(await faults(page, ['region', 'label-content-name-mismatch']), []);
      await page.screenshot({ path: '.build/scratch/phone-nearby.png' });
      await page.evaluate(() => {
        window.open = (url) => {
          document.title = String(url);
          return null;
        };
      });
      await maps.click();
      assert.equal(await page.title(), 'https://www.google.com/maps/search/?api=1&query=cafe');
      assert.deepEqual(
        mobile.errors.filter((error) => !error.startsWith('BackHandler')),
        [],
      );
    } finally {
      await mobile.close();
    }
  } finally {
    await cloud.close();
  }
});
