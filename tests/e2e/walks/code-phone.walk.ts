import assert from 'node:assert/strict';
import {
  addMessage,
  addProjectRoom,
  askComputer,
  askWorkflow,
  createRoom,
  projectOfRoom,
  shareOf,
  type Workspace,
} from '../../../packages/core/index.js';
import { faults } from '../harness/app.js';
import { fakeCloud } from '../harness/cloud.js';
import { garden } from '../harness/garden.js';
import type { Asked, Reply } from '../harness/model.js';
import { phone } from '../harness/phone.js';
import { openPhoneWeb } from '../harness/phone-web.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { addPhone, go, openSettings, signIn, synced, syncNow } from './steps.js';

const phoneOnly = ['region', 'label-content-name-mismatch'];
const wish = 'Please add a goodbye.';
function script({ system, messages }: Asked): Reply | undefined {
  if (system.includes('You do one step of a workflow')) return { text: 'Which version is it?' };
  const asked = messages.findLastIndex(({ role }) => role === 'user');
  if (!/^Do what &garden #5/.test(messages[asked]?.content ?? '')) return undefined;
  // The phone sends only the number. The computer adds what the issue says.
  assert.ok(messages.some(({ content }) => content.includes(wish)));
  return messages.slice(asked + 1).some(({ role }) => role === 'tool')
    ? { text: 'There is a goodbye.' }
    : { tool: { name: 'create_file', args: { path: 'goodbye.txt', content: 'bye\n' } } };
}

/** What the phone writes when the person gives an issue to an agent. */
const delegate = (roomId: string) => (state: Workspace) => {
  const project = state.projects![0]!.id;
  const agentId = state.agents[0]!.id;
  const room = { id: roomId, title: '#5 An old one', agentIds: [agentId] };
  const made = addProjectRoom(createRoom(state, room), project, roomId);
  const named = { kind: 'issue' as const, id: project + '.5', title: 'garden #5' };
  const said = addMessage(made, roomId, {
    role: 'user',
    text: 'Do what &garden #5 asks for.',
    mentions: [named],
  });
  return askComputer(said, roomId, [agentId], new Date(), '', { computer: true });
};

walk('Code: a phone gives work to the computer that allows it, and only there', async (open) => {
  const github = await garden(wish);
  const cloud = await fakeCloud();
  cloud.state.plan = 'premium';
  try {
    const app = await open({
      workspace: ready(),
      cloud,
      programs: true,
      github: github.root,
      routes: github.routes,
    });
    const { page, model } = app;
    model.on(script);
    await signIn(app, 'ann');
    await synced(page);
    const { code, approval } = await addPhone(page);
    const mobile = await phone(cloud, 'ann', code, approval);
    await openSettings(page);
    await page.getByRole('switch', { name: /Show Code in the menu/ }).check({ force: true });
    await go(page, 'Code');
    await page.getByRole('button', { name: 'Use a token instead' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Token').fill('github_pat_e2e');
    await dialog.getByRole('button', { name: 'Connect' }).click();
    app.host.dialog.folder = github.mine;
    await page.getByRole('button', { name: 'Add a project' }).click();
    await page.getByRole('menuitem', { name: /^From a folder/ }).click();
    await page.getByRole('button', { name: /^An old one/ }).waitFor();
    await page.getByRole('button', { name: 'New workflow' }).click();
    await dialog.getByRole('button', { name: /^Answer new issues/ }).click();
    await page.getByRole('button', { name: 'Back to garden' }).click();

    const toGarden = async () => {
      await go(page, 'Code');
      const title = page.getByRole('heading', { name: 'garden', level: 1 });
      const row = page.locator('.code-row', { hasText: 'garden' });
      await title.or(row).first().waitFor();
      if (!(await title.isVisible())) await row.first().click();
      await title.waitFor();
    };
    // Off at first: the computer leaves what a phone asks for alone.
    const answers = async (roomId: string) => {
      const room = (await mobile.sync()).rooms.find(({ id }) => id === roomId);
      return room?.messages.filter(({ role }) => role === 'assistant') ?? [];
    };
    await waitFor(async () => !!(await mobile.sync()).projects?.length, 'No project came.');
    await mobile.change(delegate('early'));
    await syncNow(page);
    await page.waitForTimeout(1500);
    assert.equal(shareOf(await mobile.sync(), app.workspace().projects![0]!.id), undefined);
    assert.equal((await answers('early')).length, 0);

    await toGarden();
    await page.getByRole('button', { name: 'Options for garden' }).click();
    await page.getByRole('menuitem', { name: 'Work from your phone' }).click();
    assert.deepEqual(await faults(page), []);
    await dialog.getByRole('button', { name: 'Turn on' }).click();
    const project = app.workspace().projects![0]!.id;
    await waitFor(
      async () => shareOf(await mobile.sync(), project)?.issues[0]?.title === 'An old one',
      'The phone did not get the list.',
    );
    await waitFor(async () => (await answers('early')).length === 1, 'The work was not done.');
    const state = app.workspace();
    assert.equal(projectOfRoom(state, 'early')?.id, project);
    assert.equal(github.branches(), 1);

    // Two taps are one run, and its comment still waits for the computer.
    const workflow = state.workflows![0]!.id;
    await mobile.change((now) => askWorkflow(now, workflow, 'issue:5'));
    await mobile.change((now) => askWorkflow(now, workflow, 'issue:5'));
    await syncNow(page);
    await toGarden();
    const ask = page.getByRole('form', { name: 'Answer new issues: #5 An old one' });
    await ask.getByRole('button', { name: 'Post comment' }).waitFor();
    await waitFor(
      async () => (await mobile.sync()).workflows?.[0]?.runs[0]?.state === 'waiting',
      'The phone did not hear that it waits.',
    );
    assert.equal(app.workspace().workflows![0]!.runs.length, 1);
    assert.equal(app.workspace().projectAsks?.length, 0);
    assert.equal(github.wrote.length, 0);

    // The same by hand, on the screen of the phone.
    const hand = await openPhoneWeb(cloud, 'ann', code);
    try {
      const { page: small } = hand;
      await small.getByRole('button', { name: 'Close' }).click();
      await small.getByRole('tab', { name: 'Plan' }).click();
      await small.getByRole('button', { name: /^Code/ }).click();
      await small.getByRole('button', { name: /^garden/ }).click();
      await small.getByText(/^Answer it on /).waitFor();
      assert.deepEqual(await faults(small, phoneOnly), []);
      await small.getByRole('button', { name: '#5 An old one', exact: true }).click();
      await small.getByRole('button', { name: 'Give it to an agent' }).click();
      const box = small.getByRole('textbox', { name: 'Message' });
      await box.waitFor();
      assert.equal(await box.inputValue(), 'Do what &garden #5 asks for.');
      assert.deepEqual(await faults(small, phoneOnly), []);
      await small.getByRole('button', { name: 'Send' }).click();
      await waitFor(
        async () =>
          (await mobile.sync()).rooms.filter(({ title }) => title === '#5 An old one').length > 2,
        'The phone did not pass it on.',
      );
      await syncNow(page);
      await small.locator('span', { hasText: 'There is a goodbye.' }).waitFor();
    } finally {
      await hand.close();
    }

    await toGarden();
    await page.getByRole('button', { name: 'Options for garden' }).click();
    await page.getByRole('menuitem', { name: 'Stop work from your phone' }).click();
    await waitFor(
      async () => !shareOf(await mobile.sync(), project),
      'The phone still has the copy.',
    );
    await mobile.change(delegate('late'));
    await syncNow(page);
    await page.waitForTimeout(1500);
    assert.equal((await answers('late')).length, 0);
  } finally {
    await cloud.close();
    await github.close();
  }
});
