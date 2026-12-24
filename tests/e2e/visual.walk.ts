/** Every screen at four widths: the stored picture, axe, no sideways scroll, focus, console. */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import type { Page } from 'playwright';
import { closeBrowser, faults, openApp, unseenFocus, type App } from './harness/app.js';
import { compare } from './harness/pictures.js';
import { pictureDay, week } from './harness/seed.js';

const widths = [
  [1440, 900],
  [1000, 800],
  [680, 800],
  [390, 844],
] as const;

/** The dock differs with the width, so a screen is reached through the control itself. */
const press = (page: Page, selector: string) =>
  page.locator(selector).first().dispatchEvent('click');
const go = (page: Page, id: string) => press(page, `[data-action=go][data-id=${id}]`);

const screens: Record<string, (page: Page) => Promise<unknown>> = {
  home: (page) => go(page, 'home'),
  team: (page) => go(page, 'team'),
  conversations: (page) => go(page, 'chats'),
  chat: async (page) => {
    await go(page, 'chats');
    await press(page, '[data-action=room][data-id=launch]');
  },
  calendar: (page) => go(page, 'calendar'),
  tasks: (page) => go(page, 'tasks'),
  automations: (page) => go(page, 'automations'),
  integrations: (page) => go(page, 'integrations'),
  settings: (page) => go(page, 'settings'),
  documents: (page) => go(page, 'documents'),
  'document-text': async (page) => {
    await go(page, 'documents');
    if (await page.locator('[data-action=document-open]').count())
      await press(page, '[data-action=document-open]');
    else await press(page, '[data-action=document-new][data-id=text]');
    await page.locator('#document-pane .tx-bar').waitFor();
  },
};

let app: App;
let fresh: App;
let drawing: Page;

before(async () => {
  app = await openApp({ workspace: week(), now: pictureDay });
  fresh = await openApp({ now: pictureDay });
  drawing = await app.page.context().browser()!.newPage();
});
after(async () => {
  await app?.close();
  await fresh?.close();
  await closeBrowser();
});

async function look(subject: () => App, name: string, show: (page: Page) => Promise<unknown>) {
  const { page, errors } = subject();
  const wrong: string[] = [];
  for (const [width, height] of widths) {
    const at = `${name}-${width}`;
    await page.setViewportSize({ width, height });
    await show(page);
    await page.evaluate(() => document.fonts.ready);
    // What the screen loads after it is drawn.
    await page.waitForTimeout(600);
    await page.mouse.move(0, 0);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const picture = await compare(
      drawing,
      at,
      await page.screenshot({ animations: 'disabled', caret: 'hide' }),
    );
    if (picture) wrong.push(picture);
    wrong.push(...(await faults(page)).map((fault) => `${at}: ${fault}`));
    wrong.push(...(await unseenFocus(page)).map((found) => `${at}: no visible focus on ${found}`));
    wrong.push(...errors.splice(0).map((error) => `${at}: console: ${error}`));
  }
  assert.deepEqual(wrong, []);
}

test('first start', () =>
  look(
    () => fresh,
    'first-start',
    async () => {},
  ));
for (const [name, show] of Object.entries(screens)) test(name, () => look(() => app, name, show));
