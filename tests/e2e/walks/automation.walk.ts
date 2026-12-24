import assert from 'node:assert/strict';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { go } from './steps.js';

walk('an automation built from blocks runs and leaves a task', async (open) => {
  const app = await open({ workspace: ready() });
  const { page, model } = app;
  model.on((asked) =>
    asked.last.includes('Sum up the morning') ? { text: 'Two meetings before noon.' } : undefined,
  );
  await go(page, 'Automations');
  await page.getByRole('button', { name: 'Build with blocks' }).click();
  const add = async (kind: string) => {
    await page.getByRole('button', { name: 'Add a block at the end' }).click();
    await page.getByRole('dialog').getByRole('button', { name: kind }).click();
  };
  await add('Ask an agent');
  const words = page.getByRole('textbox', { name: 'What should they do?' });
  await words.pressSequentially('Sum up  morning');
  // Typing in the middle keeps the field, the caret and the spaces as they are.
  for (let back = 0; back < 'morning'.length + 1; back++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('the');
  assert.equal(await words.inputValue(), 'Sum up the morning');
  await add('Add a task');
  await page
    .getByRole('textbox', { name: /task|title/i })
    .first()
    .pressSequentially('Read the summary');
  await page.getByRole('button', { name: 'Run now' }).click();
  await waitFor(
    () => app.workspace().tasks.some((task) => task.title === 'Read the summary'),
    'The last block did not run.',
  );
  assert.ok(model.asked.some((asked) => asked.last.includes('Sum up the morning')));
  // Everything typed into one field is one step of Undo.
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: /Add the task “”/ }).waitFor();
});
