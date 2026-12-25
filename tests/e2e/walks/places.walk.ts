import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { faults } from '../harness/app.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { go, openSettings } from './steps.js';

/** Set to a folder to keep pictures of the states. */
const pictures = process.env.PLACE_PICTURES;

walk('a place on a task, by its name, and what the computer says of the phone', async (open) => {
  const { page, workspace } = await open({ workspace: ready() });
  const picture = async (name: string) => {
    if (!pictures) return;
    await mkdir(pictures, { recursive: true });
    await page.screenshot({ path: `${pictures}/desktop-${name}.png` });
  };
  await go(page, 'Tasks');
  const quick = page.getByRole('textbox', { name: 'New task' });
  await quick.fill('Buy batteries');
  await quick.press('Enter');
  await page.getByRole('button', { name: 'Buy batteries', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Where' }).fill('Shop');
  await dialog.getByRole('combobox', { name: 'Remind me there' }).selectOption('arrive');
  assert.deepEqual(await faults(page), []);
  await picture('task-editor');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Set this place on your phone to be reminded there.').waitFor();
  await waitFor(() => !!workspace().placeLinks?.length, 'The place was not saved.');
  assert.deepEqual(
    workspace().places!.map(({ name, located }) => ({ name, located })),
    [{ name: 'Shop', located: undefined }],
  );
  assert.equal(workspace().placeLinks![0]!.remind, 'arrive');

  await page.getByRole('button', { name: 'Buy batteries', exact: true }).click();
  await dialog.getByText('Set this place on your phone.').waitFor();
  await picture('task-editor-unknown-place');
  await page.keyboard.press('Escape');

  await openSettings(page);
  const row = page.getByRole('listitem').filter({ hasText: 'Places from your phone' });
  await row.getByText('Turn on syncing to see them here.').waitFor();
  await row.scrollIntoViewIfNeeded();
  assert.deepEqual(await faults(page), []);
  await picture('settings');
});

walk('the setup names the places of the phone and asks for nothing', async (open) => {
  const { page } = await open();
  await page.getByRole('textbox', { name: 'Name' }).fill('Sam');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('heading', { name: 'Where should replies come from?' }).waitFor();
  const row = page.getByRole('listitem').filter({ hasText: 'Places from your phone' });
  const skip = page.getByRole('button', { name: /^(Skip|Later)$/ });
  while (!(await row.count())) await skip.first().click();
  await row.scrollIntoViewIfNeeded();
  assert.deepEqual(await faults(page), []);
  if (pictures) {
    await mkdir(pictures, { recursive: true });
    await page.screenshot({ path: `${pictures}/desktop-setup.png` });
  }
});
