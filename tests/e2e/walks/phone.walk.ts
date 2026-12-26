import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Page } from 'playwright';
import { faults } from '../harness/app.js';
import { fakeCloud } from '../harness/cloud.js';
import { planning } from '../harness/model.js';
import { openPhoneWeb } from '../harness/phone-web.js';
import { ready } from '../harness/seed.js';
import { shown, waitFor, walk } from '../harness/walk.js';
import { addPhone, go, say, signIn, syncCode, synced, syncNow } from './steps.js';

const mailed = { to: 'bob@example.com', subject: 'Keys', body: 'They are at the desk.' };
// The web export is a phone screen in a browser and has no landmarks. The naming rule of axe also
// counts the hint under a title as its label, so misnamed() looks at the title alone.
const phoneOnly = ['region', 'label-content-name-mismatch'];
// No sheet of the phone has a dialog name, and while one opens its view has no role yet.
const sheet = [...phoneOnly, 'aria-allowed-attr', 'aria-dialog-name'];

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

/** Whether the glass behind the sheet in front can be seen. */
const glassed = () => {
  let node = [...document.querySelectorAll<HTMLElement>('[role=button]')].findLast(
    ({ innerText }) => innerText.trim() === 'Done',
  )?.parentElement;
  while (node) {
    const back = node.previousElementSibling;
    if (back && getComputedStyle(back).pointerEvents === 'none' && back.childElementCount > 1)
      return getComputedStyle(back).opacity === '1';
    node = node.parentElement;
  }
  return false;
};

walk('the screens of the phone, and an approval tapped on one', async (open) => {
  const cloud = await fakeCloud();
  cloud.state.works = true;
  try {
    const app = await open({ workspace: ready(), cloud, mail: true });
    app.model.on((asked) => {
      if (asked.last.includes('Use Mail: what is new?'))
        return { text: planning(asked) ? '{"action":"answer"}' : 'Nothing new came.' };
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
      // Leaving a screen that still loads would be noted as an error of the app.
      const visit = async (path: string) => {
        await page.waitForLoadState('networkidle');
        await page.goto(new URL(path, page.url()).href);
      };

      await page.getByRole('button', { name: 'Close' }).click();
      await holds('home', 'Waiting for you');
      await visit('/settings');
      await holds('settings', 'ann@example.com');
      for (const about of ['Work in the cloud', 'Approve from this phone']) {
        const more = page.getByRole('button', { name: `Know more: ${about}` });
        await more.scrollIntoViewIfNeeded();
        await more.click();
        const done = page.getByRole('button', { name: 'Done' });
        // The walks run with reduced motion, which once left the sheet without its glass.
        await waitFor(() => page.evaluate(glassed), `${about} has no background.`);
        await shown(done);
        assert.deepEqual(await faults(page, sheet), [], about);
        await page.screenshot({ path: `.build/scratch/${about}.png` });
        await done.click();
        await done.waitFor({ state: 'detached' });
      }
      await page.getByRole('textbox', { name: 'Code from your computer' }).fill(approval);
      await page.getByRole('button', { name: 'Use this code' }).click();
      await visit('/');
      const field = page.getByRole('textbox', { name: 'Message' });
      for (const [typed, offered, written] of [
        ['Ask @mi', /^@Mira, /, 'Ask @Mira '],
        ['/bro', /^Use the browser, /, 'Use the browser: '],
        ['See #', /^#.+, Chat$/, /^See #.+ $/],
      ] as const) {
        await field.fill('');
        await field.pressSequentially(typed);
        const offer = page.getByRole('button', { name: offered }).first();
        await offer.waitFor();
        assert.deepEqual(await faults(page, phoneOnly), [], typed);
        await page.screenshot({ path: `.build/scratch/list ${typed.replace('/', '')}.png` });
        await offer.click();
        assert.match(
          await field.inputValue(),
          typeof written === 'string' ? new RegExp(`^${written}$`) : written,
        );
        await offer.waitFor({ state: 'detached' });
      }
      // In the middle of a sentence too.
      await field.fill('Ask about it');
      for (let at = 0; at < 'about it'.length; at++) await field.press('ArrowLeft');
      await field.pressSequentially('@mi');
      await page.getByRole('button', { name: /^@Mira, / }).click();
      assert.equal(await field.inputValue(), 'Ask @Mira about it');
      await field.fill('/');
      await page.getByRole('button', { name: /^Work as a team/ }).waitFor();
      await page.screenshot({ path: '.build/scratch/list slash.png' });
      // The integrations of the computer, and a question that only it can answer.
      await field.fill('');
      await field.pressSequentially('/mail');
      await page.getByRole('button', { name: /^Mail, On / }).click();
      await page.screenshot({ path: '.build/scratch/list service.png' });
      assert.equal(await field.inputValue(), 'Use Mail: ');
      await field.pressSequentially('what is new?');
      await page.getByRole('button', { name: 'Send' }).click();
      await page.getByText('Nothing new came.').waitFor({ timeout: 25_000 });
      await visit('/');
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

walk('a document made on a narrow phone reaches the computer', async (open) => {
  const cloud = await fakeCloud();
  try {
    const app = await open({ workspace: ready(), cloud });
    await signIn(app, 'ann');
    await synced(app.page);
    const code = await syncCode(app.page);
    const mobile = await openPhoneWeb(cloud, 'ann', code, { width: 360, height: 740 });
    try {
      const { page } = mobile;
      await page.getByRole('button', { name: 'Close' }).click();
      await page.getByRole('tab', { name: 'Documents' }).click();
      await page.getByText('No documents yet').waitFor();
      const name = page.getByRole('tab', { name: 'Documents' }).getByText('Documents');
      assert.ok(
        await name.evaluate((node) => node.scrollWidth <= node.clientWidth),
        'The name of the tab is cut short: ' +
          (await name.evaluate((node) => node.scrollWidth + ' in ' + node.clientWidth)),
      );
      assert.deepEqual(await faults(page, phoneOnly), []);
      await page.screenshot({ path: '.build/scratch/phone-documents.png' });
      await page.getByRole('button', { name: 'New document' }).click();
      await page.getByRole('button', { name: /^Open a file/ }).waitFor();
      await page.screenshot({ path: '.build/scratch/phone-new-document.png' });
      await page.getByRole('button', { name: /^Text,/ }).click();
      const editor = page.frameLocator('iframe');
      await editor.getByRole('button', { name: 'Start writing' }).click();
      await page.keyboard.type('Fly on Friday.');
      await page.screenshot({ path: '.build/scratch/phone-editor.png' });
      await page.getByRole('button', { name: 'Document options' }).click();
      await page.getByRole('button', { name: 'Export' }).click();
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: 'PDF', exact: true }).click();
      const exported = await download;
      assert.equal(exported.suggestedFilename(), 'Untitled text.pdf');
      const pdf = await readFile((await exported.path())!);
      assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await page.getByRole('button', { name: /^Untitled text/ }).waitFor();
      assert.deepEqual(await faults(page, phoneOnly), []);
      await waitFor(() => cloud.files.size > 0, 'The phone did not upload the document.');
      // The computer would take its own turn five minutes from now.
      await syncNow(app.page);
      await waitFor(
        () => app.workspace().documents?.some(({ title }) => title === 'Untitled text') ?? false,
        'The document did not reach the computer.',
      );
      const { data } = await app.api(
        'GET',
        `/v1/files/${app.workspace().documents![0]!.versions.at(-1)!.file.id}`,
      );
      assert.equal(Buffer.from(String(data), 'base64').toString(), 'Fly on Friday.');
      // A wide table keeps readable columns and moves sideways.
      await page.getByRole('button', { name: 'New document' }).click();
      await page.getByRole('button', { name: /^Text,/ }).click();
      await editor.getByRole('button', { name: 'Start writing' }).click();
      const cell = 'A longer remark about this part of the trip';
      await page.keyboard.insertText(
        `| Day | City | Plan | Hotel |\n|---|---|---|---|\n| 1 | Lisbon | ${cell} | ${cell} |`,
      );
      await page.keyboard.press('Escape');
      const table = editor.locator('.tx-block[data-type="table"]');
      await table.getByRole('cell', { name: cell }).first().waitFor();
      await page.screenshot({ path: '.build/scratch/phone-table.png' });
      const wide = await table.evaluate((block) => ({
        moves: block.scrollWidth > block.clientWidth,
        columns: [...block.querySelectorAll('td')].map((entry) => entry.offsetWidth),
        page: document.documentElement.scrollWidth <= innerWidth,
      }));
      assert.ok(wide.moves && wide.page, JSON.stringify(wide));
      assert.ok(wide.columns[2]! >= 200 && wide.columns[1]! >= 60, JSON.stringify(wide));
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
