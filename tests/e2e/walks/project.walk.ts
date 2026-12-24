import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Asked, Reply } from '../harness/model.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { say } from './steps.js';

const use = (name: string, args: object): Reply => ({ tool: { name, args } });
const list = (...changes: string[]) => use('task_list', { changes });
const edit = (old: string, next: string) =>
  use('replace_in_file', { path: 'greeting.txt', old, new: next });
// Only programs of the system: the walls close the home folder, where a test's Node may live.
const show = ['cat', 'greeting.txt'];
const check = ['grep', 'hello', 'greeting.txt'];

/** What the model does for a message: one tool after another, then its words. */
const plans: [RegExp, Reply[]][] = [
  [
    /Say hi properly/,
    [
      list('add: Change the greeting', 'add: Check it', 'add: Tell you', 'start: 1'),
      edit('howdy', 'hi'),
      list('done: 1', 'start: 2'),
      use('run_command', { argv: show }),
      list('done: 2', 'done: 3'),
      { text: 'It says hi now.' },
    ],
  ],
  [/Make it rude/, [edit('hi', 'go away'), { text: 'Done, though I would not.' }]],
  [/until the check passes/, [use('work_until_passes', { argv: check }), { text: 'I will look.' }]],
  [/The check failed/, [edit('hi', 'hello'), { text: 'It should pass now.' }]],
  [
    /Start the server/,
    [
      use('start_process', { name: 'Server', argv: ['tail', '-f', 'server.log'] }),
      { text: 'It is up.' },
    ],
  ],
  [/Run it once more/, [use('run_command', { argv: show }), { text: 'Ran.' }]],
];
function script({ messages }: Asked): Reply | undefined {
  const at = messages.findLastIndex((message) => message.role === 'user');
  const steps = plans.find(([words]) => words.test(messages[at]?.content ?? ''))?.[1];
  return steps?.[messages.slice(at + 1).filter((message) => message.role === 'tool').length];
}

walk('a folder is worked in from a chat, and only what is applied changes it', async (open) => {
  const folder = await mkdtemp(join(tmpdir(), 'maxelle-e2e-folder-'));
  const read = () => readFile(join(folder, 'greeting.txt'), 'utf8');
  await writeFile(join(folder, 'greeting.txt'), 'howdy\n');
  await writeFile(join(folder, 'server.log'), 'http://localhost:4999\n');
  try {
    const app = await open({ workspace: ready(), programs: true });
    const { page, model } = app;
    model.on(script);
    const card = page.getByRole('region', { name: 'Work in the folder' });
    const run = card.getByRole('button', { name: 'Run once' });
    const tasks = page.getByRole('region', { name: 'Task list' });
    /** Says yes to every command until the words of the reply are there. */
    const through = async (words: string) => {
      const done = page.getByText(words);
      const open = run.and(page.locator(':not([data-pending])'));
      await waitFor(async () => {
        // Without a sandbox the next question may take the place of this one at once.
        await open.click({ timeout: 1000 }).catch(() => {});
        return (await done.count()) > 0;
      }, `"${words}" was never said.`);
    };

    await say(page, 'Hello');
    await page.getByText('Noted.').waitFor();
    app.host.dialog.folder = folder;
    await page.getByRole('button', { name: 'Add to message' }).click();
    await page.getByRole('menuitem', { name: 'Work in a folder' }).click();
    await page.getByRole('button', { name: /^Stop working in maxelle-e2e-folder-/ }).waitFor();

    await say(page, 'Say hi properly');
    await page.getByRole('button', { name: 'Allow', exact: true }).click();
    // A command waits for a yes, and the list shows where the work is.
    await run.waitFor();
    await card.getByText('cat greeting.txt').waitFor();
    await tasks.getByText('1 of 3 done').waitFor();
    await through('It says hi now.');
    await tasks.getByRole('button', { name: '3 steps done' }).waitFor();
    assert.equal(await read(), 'howdy\n');

    const changes = page.getByRole('region', { name: '1 file changed' });
    await changes.getByRole('button', { name: '1 file changed' }).click();
    await changes.getByRole('button', { name: /^greeting\.txt/ }).click();
    await changes.getByText('+ hi').waitFor();
    await changes.getByRole('button', { name: 'Apply all' }).click();
    await page.getByRole('region', { name: '1 change applied' }).waitFor();
    assert.equal(await read(), 'hi\n');

    await say(page, 'Make it rude');
    await page.getByText('Done, though I would not.').waitFor();
    await changes.getByRole('button', { name: 'Discard all' }).click();
    await changes.waitFor({ state: 'detached' });
    assert.equal(await read(), 'hi\n');

    await say(page, 'Work until the check passes');
    await through('The check passed after 2 rounds.');
    await changes.getByRole('button', { name: 'Discard all' }).click();
    await changes.waitFor({ state: 'detached' });

    await say(page, 'Start the server');
    await through('It is up.');
    await page.getByText('Server is running').waitFor();
    await page.getByRole('button', { name: '1 running in the background' }).click();
    const panel = page.getByRole('dialog');
    await panel.getByRole('button', { name: 'Stop all' }).click();
    await page.getByText('Server is running').waitFor({ state: 'detached' });
    await panel.getByRole('button', { name: 'Close' }).click();

    // The Stop of the composer is the Stop of work in a folder too.
    await say(page, 'Run it once more');
    await run.waitFor();
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await card.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'detached' });
    assert.equal(await page.getByText('Ran.', { exact: true }).count(), 0);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
