import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { faults } from '../harness/app.js';
import { fakeCloud } from '../harness/cloud.js';
import { openPhoneWeb } from '../harness/phone-web.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { addPhone, approveFromPhone, openSettings, signIn, synced } from './steps.js';

const phoneOnly = ['region', 'label-content-name-mismatch'];
const pictures = process.env.PICTURES ?? '.build/scratch/watch';

walk('a phone sees and uses the screen of the computer once it is allowed there', async (open) => {
  const cloud = await fakeCloud();
  await mkdir(pictures, { recursive: true });
  try {
    const app = await open({ workspace: ready(), cloud, screen: true });
    await signIn(app, 'ann');
    await synced(app.page);
    const { code, approval } = await addPhone(app.page);
    await waitFor(() => !!app.workspace().minds?.length, 'The computer did not say its name.');
    const mobile = await openPhoneWeb(cloud, 'ann', code);
    try {
      const { page } = mobile;
      await page.getByRole('button', { name: 'Close' }).click();
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await approveFromPhone(page, approval);
      await page.goBack();

      await page.getByRole('button', { name: /^Your computer is connected/ }).click();
      await page.getByRole('button', { name: /^See / }).first().click();
      await page.getByText(/Turn it on there in Settings/).waitFor();
      assert.deepEqual(await faults(page, phoneOnly), []);
      await page.screenshot({ path: `${pictures}/phone-not-allowed.png` });

      await openSettings(app.page);
      const allow = app.page.getByRole('switch', { name: /^Whole screen of this computer/ });
      await allow.click({ force: true });
      // The whole screen includes the browser, and that switch follows once it is kept.
      const browser = app.page.getByRole('switch', { name: /^Browser of this/ });
      await waitFor(() => browser.isChecked(), 'The switches did not turn on.');
      await allow.scrollIntoViewIfNeeded();
      await app.page.screenshot({ path: `${pictures}/desktop-switches.png` });

      await page.getByRole('button', { name: 'Try again' }).click();
      await page.getByRole('img', { name: 'Screen of your computer' }).waitFor();
      assert.deepEqual(await faults(page, phoneOnly), []);
      await page.screenshot({ path: `${pictures}/phone-screen.png` });

      await page.getByText(/turn on Control of this computer/).waitFor();
      await app.page
        .getByRole('switch', { name: /^Control of this computer/ })
        .click({ force: true });
      // What the phone may do changed, so it asks again.
      await page.getByRole('button', { name: 'Try again' }).click();
      await page.getByRole('button', { name: 'Take over' }).click();
      // Touches count once the computer has agreed.
      await page.getByRole('button', { name: 'Give back' }).waitFor();
      const screen = page.getByRole('img', { name: 'Screen of your computer' });
      // The square of the video, drawn by the decoder of the browser.
      const bright = () =>
        page
          .frameLocator('iframe[title="Video"]')
          .locator('canvas')
          .evaluate((canvas: HTMLCanvasElement) => {
            const [red] = canvas.getContext('2d')!.getImageData(80, 150, 1, 1).data;
            return canvas.width === 640 && red! > 180;
          });
      await waitFor(bright, 'The video was not drawn.');
      await screen.click();
      await page.getByText('Click "Send" in Mail?').waitFor();
      assert.deepEqual(await faults(page, phoneOnly), []);
      await page.screenshot({ path: `${pictures}/phone-control.png`, fullPage: true });
      await page.getByRole('button', { name: 'Go on' }).click();
      await app.page
        .getByRole('button', { name: /^Stop phone\. .* controls this screen/ })
        .waitFor();
      await page.getByRole('button', { name: 'Give back' }).click();
      await page.getByRole('button', { name: 'Take over' }).waitFor();

      const stop = app.page.getByRole('button', { name: /^Stop phone\. .* sees this screen/ });
      await stop.waitFor();
      await app.page.screenshot({ path: `${pictures}/desktop-watched.png` });
      await stop.click();
      await page.getByText('Your computer ended the view.').waitFor();
      await stop.waitFor({ state: 'detached' });
      assert.equal(await page.getByRole('img', { name: 'Screen of your computer' }).count(), 0);
    } finally {
      await mobile.close();
    }
  } finally {
    await cloud.close();
  }
});
