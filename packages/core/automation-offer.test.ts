import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acceptAutomation,
  addMessage,
  createRoom,
  createWorkspace,
  extractAutomation,
  extractPlan,
  parseWorkspace,
  proposeAutomation,
  undoAutomation,
} from './index.js';

const news = {
  title: 'Przegląd newsów',
  instruction: 'Otwórz news.ycombinator.com i wypisz dziesięć wpisów z linkami.',
  days: [0, 1, 2, 3, 4, 5, 6],
  time: '09:00',
  web: true,
};
const block = (value: unknown) => '```maxelle-automation\n' + JSON.stringify(value) + '\n```';

test('asking for something every day sets it up, and undo takes it back', () => {
  const { text, offer, invalid } = extractAutomation('Ustawione.\n\n' + block(news));
  assert.equal(text, 'Ustawione.');
  assert.equal(invalid, false);
  assert.deepEqual(offer, news);
  assert.ok(offer);
  let state = createRoom(createWorkspace(), { id: 'room', title: 'News', agentIds: ['maxelle'] });
  state = addMessage(state, 'room', { id: 'm', role: 'assistant', agentId: 'maxelle', text });
  state = proposeAutomation(state, 'room', 'm', offer);
  assert.equal(state.automations?.length ?? 0, 0);
  state = acceptAutomation(state, 'room', 'm', new Date('2026-12-22T14:00'));
  const [made] = state.automations ?? [];
  assert.equal(made.time, '09:00');
  assert.equal(made.agentId, 'maxelle');
  assert.equal(made.web, true);
  assert.equal(made.enabled, true);
  assert.equal(acceptAutomation(state, 'room', 'm'), state);
  assert.deepEqual(parseWorkspace(structuredClone(state)), state);
  state = undoAutomation(state, 'room', 'm');
  assert.deepEqual(state.automations, []);
  assert.deepEqual(parseWorkspace(structuredClone(state)), state);
});

test('a broken schedule adds nothing', () => {
  for (const wrong of [
    { ...news, time: '9' },
    { ...news, days: [] },
    { ...news, days: [7] },
    { ...news, title: ' ' },
  ])
    assert.deepEqual(extractAutomation('Ok.\n' + block(wrong)), { text: 'Ok.', invalid: true });
});

test('one reply can hold a schedule and a task', () => {
  const plan = '```maxelle-plan\n[{"kind":"task","title":"Kupić mleko"}]\n```';
  const first = extractAutomation('Gotowe.\n' + block(news) + '\n' + plan);
  assert.equal(first.offer?.title, news.title);
  const second = extractPlan(first.text);
  assert.equal(second.items[0].title, 'Kupić mleko');
  assert.equal(second.text, 'Gotowe.');
});
