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

walk('the person gives the conversation or the document more room', async (open) => {
  const { page } = await open({ workspace: ready() });
  await page.setViewportSize({ width: 1500, height: 900 });
  await newDocument(page, 'Document');
  await page.locator('#document-pane:not([data-loading])').waitFor();
  const handle = page.getByRole('separator', { name: 'Width of the conversation' });
  const left = async () => (await page.locator('#document-pane').boundingBox())?.x ?? 0;
  const start = await left();
  const drag = async (by: number) => {
    const { x, y, width, height } = (await handle.boundingBox())!;
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + by, y + height / 2, { steps: 5 });
    await page.mouse.up();
  };

  await drag(200);
  await waitFor(async () => (await left()) === start + 200, 'The conversation did not grow.');
  const cut = () =>
    page.locator('.doc-pages').evaluate((pages) => pages.scrollWidth - pages.clientWidth);
  await waitFor(async () => (await cut()) <= 0, 'The page of the document is cut off.');
  await page.screenshot({ path: '.build/scratch/split-wide.png' });
  assert.deepEqual(await faults(page), []);
  assert.equal(await page.evaluate(() => String(getSelection())), '');

  // It stops where one of the two would become too narrow to use.
  await drag(1200);
  await waitFor(async () => (await left()) === 1500 - 440, 'The document has no least width.');
  await drag(-1300);
  await waitFor(async () => (await left()) === start - 60, 'The conversation has no least width.');
  await page.screenshot({ path: '.build/scratch/split-narrow.png' });

  await handle.focus();
  await page.keyboard.press('ArrowRight');
  await waitFor(async () => (await left()) === start - 36, 'The arrow did nothing.');
  await page.reload();
  await newDocument(page, 'Document');
  await waitFor(async () => (await left()) === start - 36, 'The width was not kept.');
  await handle.dblclick();
  await waitFor(async () => (await left()) === start, 'A double click did not bring it back.');

  await page.setViewportSize({ width: 1000, height: 800 });
  await handle.waitFor({ state: 'hidden' });
});

walk('the empty paper of a text is a place to write', async (open) => {
  const app = await open({ workspace: ready() });
  const { page } = app;
  await newDocument(page, 'Text');
  const paper = (await page.locator('.tx-page').boundingBox())!;
  const tap = () => page.mouse.click(paper.x + paper.width / 2, paper.y + paper.height - 40);
  await tap();
  await page.keyboard.type('Buy bread');
  await tap();
  await page.keyboard.type(' and milk');
  await waitFor(async () => {
    const id = app.workspace().documents![0]!.versions.at(-1)!.file.id;
    const { data } = await app.api('GET', `/v1/files/${id}`);
    return Buffer.from(String(data), 'base64').toString().trim() === 'Buy bread and milk';
  }, 'The words are not in one line.');
});
