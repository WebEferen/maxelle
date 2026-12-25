import assert from 'node:assert/strict';
import {
  addMessage,
  agentShape,
  askComputer,
  askTeamStop,
  createRoom,
} from '../../../packages/core/index.js';
import { faults } from '../harness/app.js';
import { fakeCloud } from '../harness/cloud.js';
import { phone } from '../harness/phone.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { addPhone, say, signIn, synced, syncNow } from './steps.js';

const block = (...lines: string[]) => ['', '```maxelle-team', ...lines, '```'].join('\n');

walk(
  'Maxelle leads the team until the work is done, and can be paused and steered',
  async (open) => {
    const app = await open({ workspace: ready() });
    const { page, model } = app;
    const held = new Map<string, () => void>();
    const wait = (name: string) => new Promise<void>((go) => held.set(name, go));
    const asked: string[] = [];
    model.on(({ system, last, stream }) => {
      if (!stream) return undefined;
      const who = /You are (\w+)\./.exec(system)?.[1] ?? '';
      asked.push(`${who}: ${last}`);
      if (last.startsWith('Should we open')) {
        assert.match(system, /You can lead a team/);
        return {
          chunks: [
            'Mira takes the numbers, Niko the week.' +
              block('ask: Mira | Work out the costs', 'then: Niko | Plan the first week'),
          ],
        };
      }
      if (last.includes('Work out the costs')) {
        assert.match(system, /Maxelle leads/);
        return {
          chunks: ['Mira: Rent is 1800, ', 'so we need 60 guests a day.'],
          open: wait('costs'),
        };
      }
      if (last.includes('Plan the first week'))
        return { chunks: ['Start quietly ', 'on a Tuesday.'], open: wait('week') };
      if (last.includes('Answer Niko')) return { chunks: ['A quiet start costs us 400.'] };
      if (last.includes('your turn as the lead')) {
        if (system.includes('Answer Niko'))
          return { chunks: ['Result: open on Tuesday, keep 400 aside.'] };
        return {
          chunks: ['One thing is open.' + block('ask: Mira | Answer Niko: what does it cost?')],
        };
      }
      return undefined;
    });
    const messages = () => app.workspace().rooms[0]!.messages.map(({ text }) => text);
    const run = () => app.workspace().rooms[0]!.team;
    const card = page.getByRole('region', { name: 'Team work' });

    await say(page, 'Should we open the cafe in March? Think it over together.');
    await card.getByText('Mira is working').waitFor();
    await page.getByText('Rent is 1800,').waitFor();
    assert.deepEqual(app.workspace().rooms[0]!.agentIds, ['maxelle', 'mira', 'niko']);
    assert.deepEqual(await faults(page), []);

    // Paused in the middle of a message: that part is done again later.
    await card.getByRole('button', { name: 'Pause the team' }).click();
    await card.getByText('The team is paused').waitFor();
    assert.equal(run()!.parts[0]!.state, 'todo');
    await card.getByRole('button', { name: 'Let the team go on' }).click();
    await waitFor(
      () => asked.filter((line) => line.includes('Work out')).length === 2,
      'Not resumed.',
    );
    await page.getByText('Rent is 1800,').nth(1).waitFor();
    held.get('costs')!();
    await card.getByText('Niko is working').waitFor();
    await page.getByText('Start quietly').waitFor();
    held.get('week')!();

    await page.getByText('Result: open on Tuesday, keep 400 aside.').waitFor();
    await card.getByRole('button', { name: 'The team did 3 parts' }).click();
    assert.equal(await card.getByRole('listitem').count(), 3);
    assert.equal(run()!.state, 'done');
    // The name a model copied from the history is not shown twice.
    assert.ok(messages().includes('Rent is 1800, so we need 60 guests a day.'));
    assert.ok(messages().every((text) => !text.includes('maxelle-team')));
    assert.deepEqual(await faults(page), []);
  },
);

walk('agents work at the same time and ask each other, and one Stop ends it all', async (open) => {
  const app = await open({ workspace: ready() });
  const { page, model } = app;
  let go = () => {};
  const both = new Promise<void>((done) => (go = done));
  let rent = 0;
  model.on(({ system, last, stream }) => {
    if (!stream) return undefined;
    if (last.startsWith('Work on this as a team'))
      return {
        chunks: ['Both start.' + block('ask: Mira | Count the costs', 'ask: Niko | Find a place')],
      };
    if (last.startsWith('Your part now: Count the costs')) {
      assert.match(system, /You can ask these agents/);
      return {
        chunks: [
          'Beans are 300. ',
          'Niko, what is the rent?' + block('ask: Niko | What is the rent?'),
        ],
        open: both,
      };
    }
    if (last.startsWith('Your part now: Find a place'))
      return { chunks: ['A corner ', 'by the park.'], open: both };
    if (last.startsWith('Mira asks you')) return { chunks: [`The rent is ${900 + rent++}.`] };
    if (last.startsWith('Your questions are answered')) return { chunks: ['So 1200 in total.'] };
    if (last.includes('your turn as the lead')) return { chunks: ['Result: the park, for 1200.'] };
    return undefined;
  });
  const card = page.getByRole('region', { name: 'Team work' });
  const field = page.locator('#chat-input');

  await say(page, 'Work on this as a team: a cafe');
  await card.getByText('Mira and Niko are working').waitFor();
  // Both are read while they are written.
  await page.getByText('Beans are 300.').waitFor();
  await page.getByText('A corner').waitFor();
  assert.equal(await card.getByRole('listitem').count(), 0);
  await card.getByRole('button', { name: 'Mira and Niko are working' }).click();
  assert.equal(await card.getByRole('listitem').count(), 2);
  assert.deepEqual(await faults(page), []);

  await card.getByRole('button', { name: 'Pause the team' }).click();
  await card.getByText('The team is paused').waitFor();
  assert.deepEqual(
    app.workspace().rooms[0]!.team!.parts.map(({ state }) => state),
    ['todo', 'todo'],
  );
  go();
  await card.getByRole('button', { name: 'Let the team go on' }).click();
  await page.getByText('Result: the park, for 1200.').waitFor();
  const said = app
    .workspace()
    .rooms[0]!.messages.map(({ agentId, text }) => `${agentId ?? 'me'}: ${text}`);
  const at = (text: string) => said.findLastIndex((line) => line.includes(text));
  assert.ok(at('what is the rent?') < at('niko: The rent is 900.'), said.join('\n'));
  assert.ok(at('niko: The rent is 900.') < at('mira: So 1200 in total.'), said.join('\n'));
  assert.equal(rent, 1);
  assert.equal(app.workspace().rooms[0]!.team!.state, 'done');

  await field.fill('/coord');
  await page.getByText('Work as a team').click();
  assert.equal(await field.inputValue(), 'Work on this as a team: ');
});

walk('a phone starts a team on the computer, pauses it and tells it more', async (open) => {
  const cloud = await fakeCloud();
  try {
    const app = await open({ workspace: ready(), cloud });
    let go = () => {};
    let costs = 0;
    app.model.on(({ last, stream }) => {
      if (!stream) return undefined;
      if (last.startsWith('Plan the cafe'))
        return { chunks: ['Mira first.' + block('ask: Mira | Work out the costs')] };
      if (last.includes('Work out the costs'))
        return costs++
          ? { chunks: ['Without the terrace ', 'it is 900.'] }
          : { chunks: ['Rent is ', '1800.'], open: new Promise<void>((done) => (go = done)) };
      if (last.includes('your turn as the lead'))
        return costs > 1 ? { chunks: ['Result: 900.'] } : { chunks: ['Noted, no terrace.'] };
      return undefined;
    });
    await signIn(app, 'ann');
    await synced(app.page);
    const { code, approval } = await addPhone(app.page);
    const mobile = await phone(cloud, 'ann', code, approval);
    const write = (text: string) =>
      mobile.change((s) =>
        askComputer(addMessage(s, 'cafe', { role: 'user', text }), 'cafe', ['maxelle']),
      );
    const run = () => app.workspace().rooms.find(({ id }) => id === 'cafe')?.team;

    await mobile.change((s) => createRoom(s, { id: 'cafe', title: 'Cafe', agentIds: ['maxelle'] }));
    await write('Plan the cafe together');
    await syncNow(app.page);
    await waitFor(() => run()?.parts[0]?.state === 'doing' && costs === 1, 'No team started.');

    // The phone sees who works and asks for a pause.
    await waitFor(
      async () => (await mobile.sync()).rooms[0]!.team?.parts[0]?.state === 'doing',
      'The phone does not see the work.',
    );
    await mobile.change((s) => askTeamStop(s, 'cafe'));
    await syncNow(app.page);
    await waitFor(() => run()!.state === 'paused', 'The team did not pause.');
    go();

    await write('No terrace, please');
    await syncNow(app.page);
    await waitFor(() => run()!.state === 'done', 'The team did not finish.');
    const { messages } = app.workspace().rooms.find(({ id }) => id === 'cafe')!;
    assert.deepEqual(
      messages.slice(-4).map(({ text }) => text),
      [
        'No terrace, please',
        'Noted, no terrace.',
        'Without the terrace it is 900.',
        'Result: 900.',
      ],
    );
    assert.ok(messages.every(({ ask }) => !ask));
  } finally {
    await cloud.close();
  }
});

walk('a new agent keeps the look it was shown with', async (open) => {
  const app = await open({ workspace: ready() });
  await app.page.locator('[data-action="go"][data-id="team"]').first().click();
  await app.page.getByRole('button', { name: 'New agent' }).click();
  const form = app.page.locator('#agent-form');
  await form.getByRole('textbox', { name: 'Name' }).fill('Nora');
  await form.getByRole('textbox', { name: 'Role' }).fill('Spending');
  await form.getByRole('textbox', { name: 'What should this agent do?' }).fill('Watch the budget.');
  const look = () => form.locator('img').getAttribute('src');
  const first = await look();
  await form.getByRole('button', { name: 'Another look' }).click();
  const second = await look();
  assert.notEqual(second, first);
  assert.equal(await form.getByRole('textbox', { name: 'Name' }).inputValue(), 'Nora');
  assert.deepEqual(await faults(app.page), []);
  await form.getByRole('button', { name: 'Add to team' }).click();
  await form.waitFor({ state: 'hidden' });
  const added = app.workspace().agents.at(-1)!;
  assert.equal(added.name, 'Nora');
  assert.equal(second, `./assets/${agentShape(added.id)}.svg`);
});
