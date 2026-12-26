import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import type { Locator } from 'playwright';
import { faults } from '../harness/app.js';
import { fakeCloud } from '../harness/cloud.js';
import { openPhoneWeb } from '../harness/phone-web.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { signIn, syncCode, synced } from './steps.js';

const phoneOnly = ['region', 'label-content-name-mismatch'];
// No sheet of the phone has a dialog name, and while one opens its view has no role yet.
const sheet = [...phoneOnly, 'aria-allowed-attr', 'aria-dialog-name'];
const pictures = process.env.PICTURES ?? '.build/scratch/presence';

/** A sheet fades in, and contrast measured on the way there is wrong. */
const shown = async (words: Locator) => {
  await words.waitFor();
  await waitFor(
    () =>
      words.evaluate((node) => {
        for (let at: Element | null = node; at; at = at.parentElement)
          if (Number(getComputedStyle(at).opacity) < 1) return false;
        return true;
      }),
    'The sheet did not open fully.',
  );
};

walk('the phone knows whether the computer is on, and a question reaches it fast', async (open) => {
  const cloud = await fakeCloud();
  cloud.state.works = true;
  await mkdir(pictures, { recursive: true });
  try {
    const app = await open({ workspace: ready(), cloud });
    app.model.on((asked) =>
      asked.last.includes('Rome') ? { text: 'Day one is the old town.' } : undefined,
    );
    await signIn(app, 'ann');
    await synced(app.page);
    const code = await syncCode(app.page);
    // The computer says which it is with its first copy of what it knows.
    await waitFor(() => !!app.workspace().minds?.length, 'The computer did not say its name.');
    // The computer keeps its key when the phone below forgets its copy. The switch is drawn over.
    await app.page.getByRole('switch', { name: 'Sync API keys' }).click({ force: true });
    // Somebody else is in front, so the window would not sync for half an hour by itself.
    await app.page.evaluate(() => void (document.hasFocus = () => false));

    const mobile = await openPhoneWeb(cloud, 'ann', code);
    try {
      const { page } = mobile;
      await page.getByRole('button', { name: 'Close' }).click();
      const on = page.getByRole('button', { name: /^Your computer is connected/ });
      const off = page.getByRole('button', { name: /^Your computer is not connected/ });
      await on.waitFor();
      // Without a key the phone cannot answer by itself, so it asks the computer.
      await page.evaluate(() => sessionStorage.removeItem('maxelle.key.openai'));
      await page.screenshot({ path: `${pictures}/home-on.png` });
      await on.click();
      await page.getByText('Where Maxelle works').waitFor();
      await shown(page.getByText(/Work in the cloud is/));
      assert.deepEqual(await faults(page, sheet), []);
      await page.screenshot({ path: `${pictures}/sheet-on.png` });
      await page.getByRole('button', { name: 'Close' }).click();

      await page.getByRole('textbox', { name: 'Message' }).fill('Plan two days in Rome.');
      const sent = Date.now();
      await page.getByRole('button', { name: 'Send' }).click();
      await page.getByText('Day one is the old town.').waitFor({ timeout: 25_000 });
      const took = Date.now() - sent;
      console.log(`The answer of the unfocused computer took ${took} ms.`);
      assert.ok(took < 20_000, `${took} ms`);

      // With nothing new, neither side keeps telling the other to sync.
      const looks = () =>
        cloud.realtime.received.filter(({ event }) => event === 'broadcast').length;
      await new Promise((resolve) => setTimeout(resolve, 8000));
      const before = looks();
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      assert.equal(looks(), before, 'The devices keep waking each other.');

      await page.goBack();
      await on.waitFor();
      await app.page.close();
      await app.runtime.stop();
      await off.waitFor({ timeout: 40_000 });
      await page.screenshot({ path: `${pictures}/home-off.png` });
      await off.click();
      await shown(page.getByText('Off or asleep', { exact: false }));
      assert.deepEqual(await faults(page, sheet), []);
      await page.screenshot({ path: `${pictures}/sheet-off.png` });
      await page.getByRole('button', { name: 'Close' }).click();

      await page.getByRole('textbox', { name: 'Message' }).fill('And the third day?');
      await page.getByRole('button', { name: 'Send' }).click();
      await page.getByText(/Your computer is off or asleep/).waitFor();
      await page.screenshot({ path: `${pictures}/chat-off.png` });
      assert.deepEqual(
        mobile.errors.filter((error) => !error.startsWith('BackHandler')),
        [],
      );
    } catch (error) {
      await mobile.page.screenshot({ path: '.build/scratch/phone-failed.png' });
      throw error;
    } finally {
      await mobile.close();
    }
  } finally {
    await cloud.close();
  }
});
