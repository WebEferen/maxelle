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
  await page.getByRole('textbox', { name: 'What should they do?' }).fill('Sum up the morning');
  await add('Add a task');
  await page
    .getByRole('textbox', { name: /task|title/i })
    .first()
    .fill('Read the summary');
  // A field is taken once it is left.
  await page.keyboard.press('Tab');
  await page.getByRole('button', { name: 'Run now' }).click();
  await waitFor(
    () => app.workspace().tasks.some((task) => task.title === 'Read the summary'),
    'The last block did not run.',
  );
  assert.ok(model.asked.some((asked) => asked.last.includes('Sum up the morning')));
});
