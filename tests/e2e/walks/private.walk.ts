import assert from 'node:assert/strict';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { newDocument, say } from './steps.js';

const address = 'ann.nowak@example.com';

walk('personal data is hidden in a copy and put back', async (open) => {
  const { page, model, workspace } = await open({ workspace: ready() });
  model.on((asked) =>
    asked.last.includes('Write the letter')
      ? { text: `Written.\n~~~~maxelle-edit insert after 0\nWrite to ${address} soon.\n~~~~\n` }
      : undefined,
  );
  await newDocument(page, 'Document');
  await say(page, 'Write the letter');
  await page.getByRole('button', { name: 'Keep' }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Hide personal data' }).click();
  const review = page.getByRole('dialog', { name: 'Hide personal data' });
  await review
    .getByRole('button', { name: `${address} E-mail 1` })
    .first()
    .waitFor();
  await review.getByRole('button', { name: 'Make the copy' }).click();

  await page.getByText('Personal data is hidden in this copy.').waitFor();
  const content = page.getByRole('textbox', { name: 'Document content' });
  await content.getByText('Write to').first().waitFor();
  assert.doesNotMatch((await content.textContent())!, /ann\.nowak/);
  await page.getByText('Show real data', { exact: true }).last().click();
  const pane = page.getByRole('region', { name: 'Document', exact: true });
  await pane.getByText(address).waitFor();

  await page.getByRole('button', { name: 'Save with real data' }).click();
  await waitFor(() => workspace().documents!.length === 3, 'No copy with the real data.');
  await content.getByText(address).first().waitFor();
});
