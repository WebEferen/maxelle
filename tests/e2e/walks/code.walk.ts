import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright';
import { faults } from '../harness/app.js';
import { fakeCloud } from '../harness/cloud.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { go, openSettings, signIn, synced } from './steps.js';

const at = '2026-12-30T10:00:00Z';
const issue = (number: number, title: string) => ({
  number,
  title,
  state: 'open',
  user: { login: 'bo' },
  labels: [{ name: 'bug' }],
  comments: 1,
  body: 'It breaks when the password has a space.',
  updated_at: at,
});
const answers: [RegExp, unknown][] = [
  [/^\/user$/, { login: 'mira' }],
  [/^\/user\/repos/, [{ full_name: 'mira/garden', private: true, description: 'Plants' }]],
  [
    /^\/repos\/mira\/garden\/issues\?/,
    [issue(12, 'Login fails'), { ...issue(13, 'A change'), pull_request: {} }],
  ],
  [
    /^\/repos\/mira\/garden\/pulls\?/,
    [
      {
        number: 13,
        title: 'A change',
        user: { login: 'bo' },
        draft: false,
        head: { ref: 'fix', repo: { full_name: 'mira/garden' } },
        base: { ref: 'main', repo: { full_name: 'mira/garden' } },
        updated_at: at,
      },
    ],
  ],
  [/^\/repos\/mira\/garden\/actions/, { workflow_runs: [] }],
  [/^\/repos\/mira\/garden\/issues\/12$/, issue(12, 'Login fails')],
  [
    /^\/repos\/mira\/garden\/issues\/12\/comments/,
    [{ user: { login: 'eve' }, created_at: at, body: 'Same here.' }],
  ],
];
const answer = (path: string) => answers.find(([known]) => known.test(path))?.[1];

/** GitHub CLI of a computer where the person signs in while the walk goes on. */
const gh = `
const fs = require('node:fs');
const mark = process.env.HOME + '/gh-in';
const args = process.argv.slice(2);
const answers = ${JSON.stringify(answers.map(([known, body]) => [known.source, body]))};
if (args[0] === '--version') console.log('gh version 2.91.0 (2026-11-01)');
else if (args[1] === 'status') {
  if (!fs.existsSync(mark)) { console.error('You are not logged into any GitHub hosts.'); process.exit(1); }
  console.log('github.com\\n  ✓ Logged in to github.com account mira (keyring)');
} else if (args[1] === 'login') {
  console.error('! First copy your one-time code: AB12-CD34');
  setTimeout(() => fs.writeFileSync(mark, ''), 3000);
  setTimeout(() => {}, 3200);
} else if (args[0] === 'api') {
  const body = answers.find(([known]) => new RegExp(known).test(args.at(-1)))?.[1];
  console.log('HTTP/2.0 ' + (body ? 200 : 404) + ' OK\\r\\n\\r\\n' + JSON.stringify(body ?? {}));
}
`;

async function turnOn(page: Page) {
  await openSettings(page);
  await page.getByRole('switch', { name: /Show Code in the menu/ }).check({ force: true });
  await go(page, 'Code');
}
walk(
  'Code: GitHub CLI signs in, a project starts, and its conversation stays with it',
  async (open) => {
    const cloud = await fakeCloud();
    cloud.state.plan = 'premium';
    try {
      const workspace = ready();
      workspace.projects = [
        {
          id: 'p1',
          name: 'garden site',
          repo: 'mira/garden',
          branch: 'main',
          roomIds: [],
          createdAt: at,
        },
      ];
      const app = await open({ workspace, cloud, programs: true, installed: { gh } });
      const { page, model } = app;
      // Without Premium it only says what it is.
      await go(page, 'Code');
      await page.getByRole('heading', { name: 'A place for your projects' }).waitFor();
      await signIn(app, 'ann');
      await synced(page);

      await go(page, 'Code');
      await page.getByRole('button', { name: 'Connect' }).click();
      await page.getByRole('button', { name: 'Sign in to GitHub' }).click();
      await page.getByText('AB12-CD34').waitFor();
      assert.deepEqual(await faults(page), []);
      await page.getByText('Signed in as mira').waitFor();
      await page.getByRole('button', { name: 'Choose a project' }).click();
      await page.getByRole('button', { name: /^garden site/ }).click();
      await page.getByRole('button', { name: /^Login fails/ }).waitFor();
      assert.equal(await page.getByRole('button', { name: /^A change/ }).count(), 0);
      assert.deepEqual(await faults(page), []);

      await page.getByRole('button', { name: 'Talk about #12' }).click();
      const box = page.getByRole('textbox', { name: 'Message' });
      await waitFor(async () => (await box.inputValue()).includes('&garden site #12'), 'No draft.');
      await box.pressSequentially('what is wrong?');
      await box.press('Enter');
      await page.getByText('Noted.').waitFor();
      const told = model.asked
        .at(-1)!
        .messages.map(({ content }) => content)
        .join('\n');
      assert.match(told, /password has a space/);
      assert.match(told, /Same here/);

      await go(page, 'Conversations');
      await page.getByRole('heading', { name: 'Conversations' }).waitFor();
      assert.equal(await page.getByText('#12 Login fails').count(), 0);
      await go(page, 'Code');
      await page.getByRole('button', { name: 'Add a project' }).click();
      await page.getByRole('menuitem', { name: /^New project/ }).click();
      await page.getByRole('dialog').getByRole('textbox', { name: 'Name' }).fill('shed');
      await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
      await page.getByRole('heading', { name: 'shed', level: 1 }).waitFor();
      await page.getByRole('button', { name: 'New conversation' }).click();
      await page.getByRole('button', { name: 'Folder shed' }).waitFor();
      await page.getByRole('button', { name: 'Back to shed' }).click();
      await page.getByRole('button', { name: /^New conversation Nothing written yet/ }).waitFor();
    } finally {
      await cloud.close();
    }
  },
);

walk('Code: without GitHub CLI a token reaches the same list', async (open) => {
  const cloud = await fakeCloud();
  cloud.state.plan = 'premium';
  const seen: string[] = [];
  const github = createServer((req, res) => {
    seen.push(req.headers.authorization ?? '');
    const body = answer(req.url ?? '');
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((done) => github.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(github.address() as AddressInfo).port}`;
  try {
    const app = await open({
      workspace: ready(),
      cloud,
      routes: { 'https://api.github.com': url },
    });
    const { page } = app;
    await signIn(app, 'ann');
    await synced(page);
    await turnOn(page);
    await page.getByText('Missing').first().waitFor();
    await page.getByRole('button', { name: 'Use a token instead' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Token').fill('github_pat_e2e');
    await dialog.getByRole('button', { name: 'Connect' }).click();
    await page.getByRole('button', { name: 'Add a project' }).click();
    await page.getByRole('menuitem', { name: /^From GitHub/ }).click();
    await dialog.getByRole('button', { name: /mira\/garden/ }).waitFor();
    assert.deepEqual(await faults(page), []);
    assert.ok(seen.every((header) => header === 'Bearer github_pat_e2e'));
    assert.doesNotMatch(JSON.stringify(app.workspace()), /github_pat/);
  } finally {
    await cloud.close();
    github.close();
  }
});
