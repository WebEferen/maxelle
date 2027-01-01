import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { faults } from '../harness/app.js';
import { fakeCloud } from '../harness/cloud.js';
import type { Asked, Reply } from '../harness/model.js';
import { ready } from '../harness/seed.js';
import { walk } from '../harness/walk.js';
import { go, openSettings, say, signIn, synced } from './steps.js';

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Mira',
      '-c',
      'user.email=mira@example.com',
      '-c',
      'core.autocrlf=false',
      ...args,
    ],
    { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: join(cwd, 'no-config') } },
  ).trim();

/** Every file of a folder with what is in it, its history too. */
async function everything(folder: string): Promise<string> {
  const found = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = found.filter((entry) => entry.isFile()).map((e) => join(e.parentPath, e.name));
  const held = await Promise.all(
    files.sort().map(async (file) => file + '\n' + (await readFile(file)).toString('base64')),
  );
  return held.join('\n');
}

const use = (name: string, args: object): Reply => ({ tool: { name, args } });
/** The titles of the other conversations come after the question. */
const plans: [RegExp, Reply[]][] = [
  [
    /^Be kinder/,
    [
      use('replace_in_file', { path: 'greeting.txt', old: 'howdy', new: 'hello' }),
      use('propose_pull_request', { title: 'Say hello', body: 'Howdy was too much.' }),
      { text: 'It says hello now.' },
    ],
  ],
  [
    /^Add a goodbye/,
    [
      use('create_file', { path: 'goodbye.txt', content: 'bye\n' }),
      use('propose_pull_request', { title: 'Say goodbye', body: '' }),
      { text: 'There is a goodbye.' },
    ],
  ],
];
const remark = { path: 'goodbye.txt', line: 1, text: 'Nobody says who is leaving.' };
function script({ system, messages }: Asked): Reply | undefined {
  if (system.startsWith('You review a change'))
    return { text: JSON.stringify({ findings: [remark] }) };
  const at = messages.findLastIndex((message) => message.role === 'user');
  const steps = plans.find(([words]) => words.test(messages[at]?.content ?? ''))?.[1];
  return steps?.[messages.slice(at + 1).filter((message) => message.role === 'tool').length];
}

walk(
  'Code: two conversations become two pull requests, and the folder stays as it was',
  async (open) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'maxelle-e2e-github-')));
    const bare = join(root, 'mira', 'garden.git');
    const mine = join(root, 'garden');
    await mkdir(bare, { recursive: true });
    await mkdir(mine);
    git(bare, 'init', '-q', '--bare', '-b', 'main');
    git(mine, 'init', '-q', '-b', 'main');
    await writeFile(join(mine, 'greeting.txt'), 'howdy\n');
    git(mine, 'add', '.');
    git(mine, 'commit', '-q', '-m', 'Start');
    git(mine, 'push', '-q', bare, 'main');
    git(mine, 'remote', 'add', 'origin', 'https://github.com/mira/garden.git');
    // Work of the person that is in nobody's pull request.
    await writeFile(join(mine, 'greeting.txt'), 'howdy, partner\n');
    const before = await everything(mine);

    const pulls: { number: number; title: string; head: string; body: string; base: string }[] = [];
    const shown = (pull: (typeof pulls)[number]) => ({
      number: pull.number,
      title: pull.title,
      html_url: `https://github.com/mira/garden/pull/${pull.number}`,
      state: 'open',
      draft: false,
      user: { login: 'mira' },
      head: { ref: pull.head, repo: { full_name: 'mira/garden' } },
      base: { ref: pull.base, repo: { full_name: 'mira/garden' } },
      updated_at: '2026-12-30T10:00:00Z',
    });
    const github = createServer((req, res) => {
      let said = '';
      req.on('data', (chunk: Buffer) => (said += chunk.toString()));
      req.on('end', () => {
        const url = new URL(req.url ?? '', 'http://x');
        const one = /^\/repos\/mira\/garden\/pulls\/(\d+)$/.exec(url.pathname)?.[1];
        let body: unknown = [];
        let status = 200;
        if (url.pathname === '/user') body = { login: 'mira', id: 7 };
        else if (url.pathname.endsWith('/actions/runs')) body = { workflow_runs: [] };
        else if (one) body = shown(pulls[Number(one) - 1]!);
        else if (url.pathname.endsWith('/pulls') && req.method === 'POST') {
          const pull = { ...JSON.parse(said), number: pulls.length + 1 };
          pulls.push(pull);
          status = 201;
          body = shown(pull);
        } else if (url.pathname.endsWith('/pulls')) {
          const head = url.searchParams.get('head');
          body = pulls.filter((pull) => !head || head === 'mira:' + pull.head).map(shown);
        }
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      });
    });
    await new Promise<void>((done) => github.listen(0, '127.0.0.1', done));
    const cloud = await fakeCloud();
    cloud.state.plan = 'premium';
    try {
      const app = await open({
        workspace: ready(),
        cloud,
        programs: true,
        github: root,
        routes: {
          'https://api.github.com': `http://127.0.0.1:${(github.address() as AddressInfo).port}`,
        },
      });
      const { page, model } = app;
      model.on(script);
      await signIn(app, 'ann');
      await synced(page);
      await openSettings(page);
      await page.getByRole('switch', { name: /Show Code in the menu/ }).check({ force: true });
      await go(page, 'Code');
      await page.getByRole('button', { name: 'Use a token instead' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Token').fill('github_pat_e2e');
      await dialog.getByRole('button', { name: 'Connect' }).click();
      app.host.dialog.folder = mine;
      await page.getByRole('button', { name: 'Add a project' }).click();
      await page.getByRole('menuitem', { name: /^From a folder/ }).click();
      await page.getByRole('heading', { name: 'garden', level: 1 }).waitFor();

      const card = page.getByRole('region', { name: 'Work of this conversation' });
      const work = async (page: Page, words: string, answer: string) => {
        await page.getByRole('button', { name: 'New conversation' }).click();
        await say(page, words);
        await page.getByRole('button', { name: 'Allow', exact: true }).click();
        await page.getByText(answer).waitFor();
        await card.getByText('Only on this computer').waitFor();
      };
      await work(page, 'Be kinder', 'It says hello now.');
      await card.getByRole('button', { name: '1 file changed' }).click();
      await card.getByRole('button', { name: /^greeting\.txt/ }).click();
      await card.getByText('+ hello').waitFor();
      assert.deepEqual(await faults(page), []);
      await page.getByRole('button', { name: 'Back to garden' }).click();
      await work(page, 'Add a goodbye', 'There is a goodbye.');
      const send = async (title: string) => {
        await card.getByRole('button', { name: 'Open pull request' }).click();
        assert.equal(await dialog.getByLabel('Title').inputValue(), title);
        assert.deepEqual(await faults(page), []);
        await dialog.getByRole('button', { name: 'Open pull request' }).click();
        await dialog.waitFor({ state: 'hidden' });
      };
      await card.getByRole('button', { name: 'Get a second look' }).click();
      await card.getByText(remark.text).waitFor();
      assert.deepEqual(await faults(page), []);
      await card.getByRole('button', { name: 'Ask to fix' }).click();
      const box = page.getByRole('textbox', { name: /^Message/ });
      assert.match(await box.inputValue(), /goodbye\.txt:1: Nobody says/);
      await box.fill('');
      await send('Say goodbye');
      await card.getByText('#1 is open').waitFor();
      await page.getByRole('button', { name: 'Back to garden' }).click();
      await page.getByRole('button', { name: /Be kinder/ }).click();
      await send('Say hello');
      await card.getByText('#2 is open').waitFor();

      assert.deepEqual(
        pulls.map(({ title, base, body }) => [title, base, body]),
        [
          ['Say goodbye', 'main', ''],
          ['Say hello', 'main', 'Howdy was too much.'],
        ],
      );
      const changed = ({ head }: { head: string }) =>
        git(bare, 'diff', '--name-status', `main...${head}`);
      assert.deepEqual(pulls.map(changed), ['A\tgoodbye.txt', 'M\tgreeting.txt']);
      assert.equal(git(bare, 'show', `${pulls[1]!.head}:greeting.txt`), 'hello');
      assert.equal(git(bare, 'rev-list', '--count', 'main'), '1');
      assert.equal(await everything(mine), before);
    } finally {
      await cloud.close();
      github.close();
      await rm(root, { recursive: true, force: true, maxRetries: 10 });
    }
  },
);
