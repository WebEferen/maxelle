import assert from 'node:assert/strict';
import {
  addEvent,
  addMessage,
  addTask,
  assistantOf,
  createRoom,
  observeActivity,
  setRoutineSources,
  updateTask,
} from '../../../packages/core/index.js';
import { faults } from '../harness/app.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { go, openSettings } from './steps.js';

const monday = (week: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2026, 11, 21 + week * 7, hour, minute));
const day = (at: Date) => at.toISOString().slice(0, 10);

/** Four Mondays on which the person wrote notes before the same meeting. */
function mondays() {
  let state = setRoutineSources(ready(), true, ['calendar', 'tasks']);
  for (let week = -4; week <= 1; week++)
    state = addEvent(state, {
      id: 'sync' + (week + 4),
      title: 'Monday product sync',
      date: day(monday(week, 10)),
      start: '10:00',
      end: '10:45',
    });
  for (let week = -4; week < 0; week++) {
    const id = 'prep' + (week + 4);
    const before = state;
    state = addTask(state, { id, title: 'Prepare sync notes' });
    state = observeActivity(before, state, monday(week, 8, 30));
    const open = state;
    state = updateTask(state, id, { done: true });
    state = observeActivity(open, state, monday(week, 9));
  }
  state = createRoom(state, {
    id: 'room',
    title: 'Product launch',
    agentIds: ['mira'],
    createdAt: monday(-2, 10),
  });
  state = addMessage(state, 'room', {
    id: 'agreed',
    role: 'user',
    text: 'We agreed to launch the product beta in January.',
    createdAt: monday(-1, 12),
  });
  return addTask(state, { id: 'open', title: 'Send product pricing draft', eventId: 'sync4' });
}

walk(
  'a habit is noticed, asked about once, and the brief is ready with its sources',
  async (open) => {
    const { page, model, workspace } = await open({ workspace: mondays(), now: monday(0, 8, 45) });
    await go(page, 'Activity');
    await page
      .getByRole('heading', { name: /^You usually prepare before Monday product sync/ })
      .waitFor();
    assert.deepEqual(assistantOf(workspace()).briefs, []);
    assert.deepEqual(await faults(page), []);

    await page.getByRole('button', { name: 'Yes, prepare it' }).click();
    await page.getByRole('button', { name: 'Open brief' }).click();
    const brief = page.getByRole('dialog');
    await brief.getByText('Send product pricing draft').waitFor();
    await brief.getByText('We agreed to launch the product beta in January.').waitFor();
    await brief.getByRole('button', { name: /^Open message in/ }).waitFor();
    assert.deepEqual(await faults(page), []);
    assert.equal(model.asked.length, 0, 'A brief needs no model.');
  },
);

walk('help is offered with a reason, and "Don’t ask about this" is kept', async (open) => {
  const late = addTask(ready(), {
    id: 'tax',
    title: 'File the tax form',
    date: day(monday(0, 9)),
    time: '09:00',
  });
  const { page, workspace } = await open({ workspace: late, now: monday(0, 10) });
  const offer = page.getByRole('heading', { name: 'Review File the tax form' });
  await go(page, 'Activity');
  assert.equal(await offer.count(), 0, 'Something was offered before the person allowed it.');

  await openSettings(page);
  await page.getByText('Maxelle offers help with meetings').click();
  await waitFor(() => assistantOf(workspace()).attention.enabled, 'The switch did nothing.');
  await go(page, 'Activity');
  await offer.waitFor();
  assert.deepEqual(await faults(page), []);
  await page.getByRole('button', { name: 'Don’t ask about this' }).click();
  await offer.waitFor({ state: 'detached' });
  await waitFor(() => !!workspace().proactive?.muted.length, 'The answer was not kept.');
  await page.reload();
  await go(page, 'Activity');
  await page.waitForTimeout(1500);
  assert.equal(await offer.count(), 0);
  assert.equal(workspace().tasks.find((task) => task.id === 'tax')?.done, false);
});
