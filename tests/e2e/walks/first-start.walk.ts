import assert from 'node:assert/strict';
import { walk } from '../harness/walk.js';

walk('first start: a name, every step skipped, and Home', async (open) => {
  const { page, workspace } = await open();
  await page.getByRole('textbox', { name: 'Name' }).fill('Sam');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('heading', { name: 'Where should replies come from?' }).waitFor();
  const skip = page.getByRole('button', { name: /^(Skip|Later)$/ });
  while (await skip.count()) await skip.click();
  await page.getByRole('heading', { name: 'Ready, Sam.' }).waitFor();
  const summary = page.locator('.ob-summary');
  await summary.getByText('Not set — to do later').first().waitFor();
  assert.equal(await summary.getByText('llama3.2').count(), 0);
  assert.equal(await summary.getByText('A browser').count(), 0);
  await page.getByRole('button', { name: 'Finish' }).click();
  await page.getByRole('heading', { name: 'What can we do today?' }).waitFor();
  await page.reload();
  await page.getByRole('heading', { name: 'What can we do today?' }).waitFor();
  assert.equal(workspace().profile.name, 'Sam');
});
