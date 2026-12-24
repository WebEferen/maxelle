/** Steps several walks take, the way a person takes them. */
import type { Page } from 'playwright';
import type { App } from '../harness/app.js';

const kinds = {
  Document: /^Document Letters/,
  Text: /^Text Notes/,
};

export async function go(page: Page, place: string): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: place })
    .click();
}

export const openSettings = (page: Page) => go(page, 'Settings');

export async function newDocument(page: Page, kind: keyof typeof kinds): Promise<void> {
  await go(page, 'Documents');
  await page.getByRole('button', { name: 'New document' }).click();
  await page.getByRole('menuitem', { name: kinds[kind] }).click();
  await page.getByRole('region', { name: 'Document', exact: true }).getByRole('toolbar').waitFor();
}

export async function say(page: Page, words: string): Promise<void> {
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.fill(words);
  await box.press('Enter');
}

export async function signIn(app: App, person: string): Promise<void> {
  await openSettings(app.page);
  await app.page.getByRole('button', { name: 'Continue with Google' }).click();
  await app.page.getByText('Finish signing in in your browser').waitFor();
  await app.agreeInBrowser(person);
}

/** The sync code of a computer that is signed in, as the person would copy it. */
export async function syncCode(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Show code' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Enter it manually').click();
  const code = await dialog.locator('.cloud-code').innerText();
  await dialog.getByRole('button', { name: 'Close' }).click();
  return code;
}

export async function syncNow(page: Page): Promise<void> {
  await openSettings(page);
  await page.getByRole('button', { name: 'Sync now', disabled: false }).click();
  await page.getByText(/^Synced (just )?now\./).waitFor();
}

export const synced = (page: Page) => page.getByText(/^Synced (just )?now\./).waitFor();

/** Gives a phone the sync code and the right to approve, on a computer that is signed in. */
export async function addPhone(page: Page): Promise<{ code: string; approval: string }> {
  const code = await syncCode(page);
  await page.getByRole('button', { name: 'Add a phone' }).click();
  await page.getByRole('button', { name: 'Show the code' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Enter it manually').click();
  const approval = await dialog.locator('.cloud-code').innerText();
  await dialog.getByRole('button', { name: 'Close' }).click();
  return { code, approval };
}
