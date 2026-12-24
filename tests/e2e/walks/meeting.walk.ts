import assert from 'node:assert/strict';
import { fakeCloud } from '../harness/cloud.js';
import { ready } from '../harness/seed.js';
import { faults } from '../harness/app.js';
import { waitFor, walk } from '../harness/walk.js';
import { say, signIn, synced } from './steps.js';

const notes = {
  summary: 'Bo will send the offer.',
  decisions: [],
  tasks: [],
  questions: [],
  events: [],
};

walk('Maxelle is sent into a meeting from the chat and writes its notes', async (open) => {
  const cloud = await fakeCloud();
  cloud.state.meetings = true;
  try {
    const app = await open({ workspace: ready(), cloud });
    const { page, model } = app;
    model.on((asked) =>
      asked.system.startsWith('You write the notes of a meeting')
        ? { text: '```maxelle-notes\n' + JSON.stringify(notes) + '\n```' }
        : asked.last.includes('Join https://meet.google.com')
          ? { text: 'Ready.\n```maxelle-meeting\n{"title":"Weekly","time":""}\n```' }
          : undefined,
    );
    await signIn(app, 'ann');
    await synced(page);
    await page.reload();
    await say(page, 'Join https://meet.google.com/abc-defg-hij for me');
    const send = page.getByRole('button', { name: 'Send Maxelle in' });
    await send.waitFor();
    assert.ok(model.asked.some(({ system }) => system.includes('Google Meet or Zoom call')));
    assert.deepEqual(await faults(page), []);
    await send.click();
    await waitFor(() => cloud.provider.bots.size === 1, 'No bot was ordered.');
    const bot = cloud.provider.last();
    assert.equal(bot.order.bot_name, 'Maxelle, notes for Sam');
    const pane = page.getByRole('region', { name: 'Meeting' });
    await pane.getByText('Joining the meeting').waitFor();

    cloud.provider.enter(bot, 'in_call_recording');
    await cloud.heard(bot, 'Bo', 'I will send the offer');
    await pane.getByText('I will send the offer').waitFor();
    await pane.getByText('Taking notes').waitFor();
    assert.deepEqual(await faults(page), []);
    await page.setViewportSize({ width: 680, height: 800 });
    assert.deepEqual(await faults(page), []);
    await page.setViewportSize({ width: 1440, height: 900 });

    await pane.getByRole('button', { name: 'Leave' }).click();
    await page.getByText('Bo will send the offer.').waitFor();
    await waitFor(
      () => !!app.workspace().documents?.some(({ title }) => title === 'Weekly transcript'),
      'The transcript was not kept as a document.',
    );
    assert.equal(bot.forgotten, true);
    assert.deepEqual(await faults(page), []);
  } finally {
    await cloud.close();
  }
});
