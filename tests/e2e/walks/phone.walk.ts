import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { faults } from '../harness/app.js';
import { fakeCloud } from '../harness/cloud.js';
import { planning } from '../harness/model.js';
import { openPhoneWeb } from '../harness/phone-web.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { addPhone, go, say, signIn, synced, syncNow } from './steps.js';

const mailed = { to: 'bob@example.com', subject: 'Keys', body: 'They are at the desk.' };
// The web export is a phone screen in a browser and has no landmarks. The naming rule of axe also
// counts the hint under a title as its label, so misnamed() looks at the title alone.
const phoneOnly = ['region', 'label-content-name-mismatch'];

/** Controls whose spoken name leaves out the title they show, which voice commands go by. */
const misnamed = (page: Page) =>
  page.evaluate(() => {
    const plain = (text: string) =>
      text
        .toLowerCase()
        .match(/[\p{L}\p{N}]+/gu)
        ?.join(' ') ?? '';
    const roles = ['button', 'link', 'tab', 'radio', 'checkbox', 'switch'];
    return [...document.querySelectorAll<HTMLElement>('[aria-label]')]
      .filter((node) => node.checkVisibility())
      .filter((node) => roles.includes(node.getAttribute('role') ?? node.tagName.toLowerCase()))
      .map((node) => [node.getAttribute('aria-label')!, node.innerText.trim().split('\n')[0]!])
      .filter(([name, title]) => !plain(name!).includes(plain(title!)))
      .map(([name, title]) => `"${title}" is called "${name}"`);
  });

walk('the screens of the phone, and an approval tapped on one', async (open) => {
  const cloud = await fakeCloud();
  try {
    const app = await open({ workspace: ready(), cloud, mail: true });
    app.model.on((asked) => {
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
    await synced(app.page);
    const { code, approval } = await addPhone(app.page);
    await go(app.page, 'Dashboard');
    await say(app.page, 'Mail Bob about the keys');
    await app.page.getByText('The mail is ready.').waitFor();
    await syncNow(app.page);

    const mobile = await openPhoneWeb(cloud, 'ann', code);
    try {
      const { page } = mobile;
      const holds = async (screen: string, words: string | RegExp) => {
        await page.getByText(words).filter({ visible: true }).first().waitFor();
        assert.deepEqual(await faults(page, phoneOnly), [], screen);
        assert.deepEqual(await misnamed(page), [], screen);
      };
      const visit = (path: string) => page.goto(new URL(path, page.url()).href);

      await page.getByRole('button', { name: 'Close' }).click();
      await holds('home', 'Waiting for you');
      await visit('/settings');
      await holds('settings', 'ann@example.com');
      await page.getByRole('textbox', { name: 'Code from your computer' }).fill(approval);
      await page.getByRole('button', { name: 'Use this code' }).click();
      for (const [path, title] of [
        ['/plan', 'Today'],
        ['/team', 'Your team'],
        ['/activity', 'What Maxelle knows'],
        ['/automations', 'Automations'],
        ['/automation', 'New automation'],
        ['/mind', 'What Maxelle knows'],
        ['/add', 'Add'],
        ['/agent/new', 'New agent'],
        ['/documents', 'Documents'],
      ] as const) {
        await visit(path);
        await holds(path, title);
      }
      await visit('/chats');
      await page
        .getByText(/Mail Bob/)
        .first()
        .click();
      await holds('chat', 'The mail is ready.');
      await visit('/computer');
      await holds('cloud computer', 'Not turned on');
      await visit('/waiting');
      await holds('waiting', /Keys|send_mail|Send mail/);
      await page.screenshot({ path: '.build/scratch/phone-waiting.png' });
      await page
        .getByRole('button', { name: /approve|allow|send|yes/i })
        .first()
        .click();
      await syncNow(app.page);
      await waitFor(() => app.mail.sent.length === 1, 'The approval was not carried out.');
      assert.deepEqual(app.mail.sent[0], mailed);
      assert.deepEqual(
        // react-native-web says this about its own back handling.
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
