import assert from 'node:assert/strict';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { go, openSettings, say } from './steps.js';

walk('a reply streams in, and one from another assistant is stopped', async (open) => {
  const app = await open({ workspace: ready() });
  const { page, model } = app;
  let rest = () => {};
  model.on((asked) =>
    asked.last.includes('Tell me a story') && asked.stream
      ? {
          chunks: ['Once there was ', 'a lighthouse.'],
          open: new Promise<void>((go) => (rest = go)),
        }
      : undefined,
  );
  await say(page, 'Tell me a story');
  await page.getByText('Once there was').waitFor();
  assert.equal(await page.getByText('lighthouse').count(), 0);
  rest();
  await page.getByText('Once there was a lighthouse.').waitFor();

  // The fake model also speaks for an assistant on this computer, the one kind that can be stopped.
  await openSettings(page);
  await page.getByRole('button', { name: 'Connect Hermes Agent' }).click();
  const form = page.getByRole('dialog');
  await form.getByRole('textbox', { name: 'Address' }).fill(model.url);
  await form.locator('input[name=key]').fill('e2e');
  await form.getByRole('button', { name: /^(Connect|Save)/ }).click();
  await page.getByText('Connected · ').waitFor();
  model.on((asked) =>
    asked.last.includes('Count slowly') ? { chunks: ['One, two,'], open: true } : undefined,
  );
  await go(page, 'Conversations');
  await page.locator('[data-action=room]').first().click();
  await say(page, '@Hermes Count slowly');
  await page.getByText('One, two,').waitFor();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await waitFor(() => model.stopped === 1, 'The stream was not given up.');
  await page.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'detached' });
  await waitFor(
    () => app.workspace().rooms[0]!.messages.some((m) => m.outside?.text === 'One, two,'),
    'What had arrived was not kept.',
  );
});
