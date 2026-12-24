import assert from 'node:assert/strict';
import { assistantOf, setConsent } from '../../../packages/core/index.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { go, openSettings, say } from './steps.js';

walk('a memory the person writes, changes and deletes', async (open) => {
  const app = await open({ workspace: setConsent(ready(), { cloudMemory: true }) });
  const { page, model } = app;
  const notes = () => assistantOf(app.workspace()).memory.map((note) => note.text);
  const openMemory = async () => {
    await openSettings(page);
    await page.getByRole('button', { name: 'Open memory' }).click();
  };
  /** What the model was told about the person with the message that says this. */
  const told = async (words: string) => {
    await go(page, 'Dashboard');
    await say(page, words);
    await waitFor(
      () => model.asked.some((asked) => asked.last.includes(words)),
      'The model was not asked.',
    );
    return model.asked.find((asked) => asked.last.includes(words))!.system;
  };
  model.on(() => ({ text: 'Noted.' }));

  await openMemory();
  await page.getByRole('button', { name: 'Add note' }).first().click();
  await page.getByRole('textbox', { name: 'Note' }).fill('Writes in British English');
  await page.getByRole('button', { name: 'Save note' }).click();
  await page.getByRole('button', { name: 'Edit: Writes in British English' }).click();
  await page.getByRole('textbox', { name: 'Note' }).fill('Writes in Australian English');
  await page.getByRole('button', { name: 'Save note' }).click();
  await waitFor(
    () => notes().join() === 'Writes in Australian English',
    'The change was not kept.',
  );
  assert.match(await told('Draft a greeting'), /Australian English/);

  await openMemory();
  await page.getByRole('button', { name: 'Delete: Writes in Australian English' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await waitFor(() => !notes().length, 'The note is still kept.');
  await page.reload();
  assert.doesNotMatch(await told('Draft a farewell'), /Australian English/);
});
