import assert from 'node:assert/strict';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { say } from './steps.js';

walk('a reply is stopped, and messages wait their turn behind one', async (open) => {
  const app = await open({ workspace: ready() });
  const { page, model } = app;
  const held = new Map<string, () => void>();
  model.on((asked) => {
    const word = /Tell me about (\w+)/.exec(asked.last)?.[1];
    return word && asked.stream
      ? {
          chunks: [`About ${word}, `, 'and that is all.'],
          open: new Promise<void>((go) => held.set(word, go)),
        }
      : undefined;
  });
  const messages = () => app.workspace().rooms[0]!.messages.map((message) => message.text);
  const stop = page.getByRole('button', { name: 'Stop', exact: true });
  const waiting = page.getByRole('list', { name: 'Waiting messages' });

  await say(page, 'Tell me about herons');
  await page.getByText('About herons,').waitFor();
  await stop.click();
  await stop.waitFor({ state: 'detached' });
  await waitFor(() => model.stopped === 1, 'The request to the model was not ended.');
  await waitFor(() => messages().at(-1) === 'About herons,', 'What had arrived was not kept.');

  await say(page, 'Tell me about otters');
  await page.getByText('About otters,').waitFor();
  await say(page, 'Tell me about pikes');
  await say(page, 'Tell me about newts');
  await say(page, 'Tell me about voles');
  assert.equal(await waiting.getByRole('listitem').count(), 3);
  await waiting.getByRole('button', { name: 'Remove: Tell me about newts' }).click();
  await waiting.getByRole('button', { name: 'Edit: Tell me about voles' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Message' }).fill('Tell me about moles');
  await dialog.getByRole('button', { name: 'Save' }).click();

  // The one that waited goes by itself once the reply is whole.
  held.get('otters')!();
  await page.getByText('About pikes,').waitFor();
  assert.equal(await waiting.getByRole('listitem').count(), 1);

  // "Now" keeps what was written and answers at once.
  await waiting.getByRole('button', { name: 'Now: Tell me about moles' }).click();
  await page.getByText('About moles,').waitFor();
  await waiting.waitFor({ state: 'detached' });
  held.get('moles')!();
  await page.getByText('About moles, and that is all.').waitFor();
  assert.deepEqual(messages().slice(-4), [
    'Tell me about pikes',
    'About pikes,',
    'Tell me about moles',
    'About moles, and that is all.',
  ]);

  // After a Stop nothing is sent until the person says so.
  await say(page, 'Tell me about swifts');
  await page.getByText('About swifts,').waitFor();
  await say(page, 'Tell me about terns');
  await stop.click();
  await stop.waitFor({ state: 'detached' });
  await waiting.getByRole('button', { name: 'Send: Tell me about terns' }).click();
  await page.getByText('About terns,').waitFor();
  held.get('terns')!();
  await page.getByText('About terns, and that is all.').waitFor();
});
