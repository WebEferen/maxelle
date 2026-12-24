import assert from 'node:assert/strict';
import { faults } from '../harness/app.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { go, newDocument, say } from './steps.js';

walk('an agent writes a document, the person undoes, edits and exports it', async (open) => {
  const app = await open({ workspace: ready() });
  const { page, model } = app;
  model.on((asked) =>
    asked.last.includes('Write the plan')
      ? {
          text: 'I added the plan.\n~~~~maxelle-edit insert after 0\n# Launch plan\n\nCall the printer.\n~~~~\n',
        }
      : undefined,
  );
  const file = async (id: string) =>
    Buffer.from(String((await app.api('GET', `/v1/files/${id}`)).data), 'base64').toString();
  const text = async () => file(app.workspace().documents![0]!.versions.at(-1)!.file.id);

  await newDocument(page, 'Text');
  await say(page, 'Write the plan');
  await page.getByRole('heading', { name: 'Launch plan' }).waitFor();
  await page.getByText('Maxelle changed 1 place.').waitFor();
  await page.locator('[data-document=undo-agent]').click();
  await page.getByRole('heading', { name: 'Launch plan' }).waitFor({ state: 'detached' });

  await say(page, 'Write the plan');
  await page.getByRole('button', { name: 'Keep' }).click();
  await page.getByRole('button', { name: 'Source' }).click();
  const source = page.getByRole('region', { name: 'Pages' }).getByRole('textbox');
  await source.press('ControlOrMeta+End');
  await source.pressSequentially(' Today.');
  await waitFor(async () => (await text()).includes('Call the printer. Today.'), 'Not saved.');

  await page.getByRole('button', { name: 'Export' }).click();
  await page.getByRole('menuitem', { name: 'Markdown file' }).click();
  await page.getByText(/^Exported .*\.md\.$/).waitFor();
  const [exported] = app.workspace().documents![0]!.exports!;
  assert.match(await file(exported!), /^# Launch plan\n\nCall the printer\. Today\./);
});

walk('every kind of document is in the menu, which fits the window', async (open) => {
  const { page } = await open({ workspace: ready() });
  for (const [width, height] of [
    [1180, 800],
    [1075, 740],
    [740, 530],
  ] as const) {
    await page.setViewportSize({ width, height });
    await go(page, 'Documents');
    await page.getByRole('button', { name: 'New document' }).click();
    const last = page.getByRole('menuitem', { name: /^Open a file/ });
    const box = (await last.boundingBox())!;
    await page.screenshot({ path: `.build/scratch/documents-${width}.png` });
    assert.ok(box.y + box.height <= height, `${width}x${height}: ends at ${box.y + box.height}`);
    assert.deepEqual(await faults(page), []);
    await page.keyboard.press('Escape');
  }
});

walk('the header of a document stays on one line at every width', async (open) => {
  const { page } = await open({ workspace: ready() });
  await newDocument(page, 'Document');
  const header = page.locator('#document-pane header');
  await page.locator('#document-pane:not([data-loading])').waitFor();
  for (let width = 1700; width >= 700; width -= 100) {
    await page.setViewportSize({ width, height: 800 });
    await page.screenshot({ path: `.build/scratch/header-${width}.png` });
    const { height, spill, pane } = await header.evaluate((element) => ({
      height: element.clientHeight,
      spill: element.scrollWidth - element.clientWidth,
      pane: element.clientWidth,
    }));
    assert.ok(height < 60 && spill <= 0, `${width} (pane ${pane}): ${height} high, ${spill} out`);
    // What has no room in the line is in the menu.
    const inLine = await header.getByRole('button', { name: 'Versions' }).isVisible();
    assert.equal(await header.getByRole('button', { name: 'More' }).isVisible(), !inLine);
  }
});
