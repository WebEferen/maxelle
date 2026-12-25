import assert from 'node:assert/strict';
import { addMessage, askComputer, askTeamStop, createRoom } from '../../../packages/core/index.js';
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
              block('ask: Mira | Work out the costs', 'ask: Niko | Plan the first week'),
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
