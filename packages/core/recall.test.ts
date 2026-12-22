import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addMessage,
  answerRecall,
  askRecall,
  createRoom,
  createWorkspace,
  extractRecall,
  findConversations,
  mentionedAgents,
  parseWorkspace,
  recallExcerpts,
  setSettings,
} from './index.js';

function workspace() {
  let state = createWorkspace();
  const add = (id: string, title: string, text: string) => {
    state = createRoom(state, { id, title, agentIds: ['maxelle'] });
    state = addMessage(state, id, { id: id + '-1', role: 'user', text });
  };
  add('now', 'Dzisiaj', 'Ile kosztowała oferta dla Ani?');
  add('offer', 'Oferta', 'Wysłałem ofertę Ani, cena 4200 zł');
  add('secret', 'Zdrowie', 'Wizyta u lekarza w piątek');
  return addMessage(state, 'now', {
    id: 'ask',
    role: 'assistant',
    agentId: 'maxelle',
    text: 'Potrzebuję zgody.',
  });
}

test('only matching conversations are offered, never the current one', () => {
  const state = workspace();
  assert.deepEqual(findConversations(state, 'now', 'oferta Ani cena'), ['offer']);
  assert.deepEqual(findConversations(state, 'now', 'spadochron'), []);
  assert.deepEqual(findConversations(state, 'now', ''), []);
});

test('excerpts contain only the approved conversation and nothing is copied into the room', () => {
  let state = askRecall(workspace(), 'now', 'ask', 'oferta cena', ['offer', 'gone']);
  assert.deepEqual(parseWorkspace(structuredClone(state)), state);
  const recall = state.rooms[0].messages[1].recall!;
  const text = recallExcerpts(state, recall);
  assert.match(text, /4200/);
  assert.doesNotMatch(text, /lekarza/);
  state = answerRecall(state, 'now', 'ask', 'allowed');
  assert.doesNotMatch(JSON.stringify(state.rooms[0]), /4200/);
  assert.throws(() => answerRecall(state, 'now', 'ask', 'allowed'), /already answered/);
});

test('long conversations keep the closest messages', () => {
  let state = workspace();
  for (let i = 0; i < 40; i++)
    state = addMessage(state, 'offer', { role: 'user', text: 'x'.repeat(900) + i });
  const recall = { state: 'asked' as const, query: 'oferta cena', roomIds: ['offer'] };
  const text = recallExcerpts(state, recall);
  assert.match(text, /4200/);
  assert.ok(text.length < 7000);
});

test('the request block is removed from the reply', () => {
  const block = 'Zapytam.\n```maxelle-recall\n{"query":" oferta  Ani "}\n```';
  assert.deepEqual(extractRecall(block), { text: 'Zapytam.', query: 'oferta Ani' });
  assert.deepEqual(extractRecall('A\n```maxelle-recall\nnope'), { text: 'A', query: '' });
  assert.deepEqual(extractRecall('Plain'), { text: 'Plain', query: '' });
});

test('mentions find agents by name, not addresses or parts of words', () => {
  const state = createWorkspace();
  const [first] = state.agents;
  const named = {
    ...state,
    agents: [first, { ...first, id: 'a', name: 'Ana' }, { ...first, id: 'b', name: 'Ana Maria' }],
  };
  assert.deepEqual(mentionedAgents(named, 'Hi @ana maria, and @Maxelle!'), ['b', first.id]);
  assert.deepEqual(mentionedAgents(named, '@Ana?'), ['a']);
  assert.deepEqual(mentionedAgents(named, 'me@ana.com @anastasia @nobody'), []);
});

test('the dictation language is optional and can go back to the system one', () => {
  const chosen = setSettings(createWorkspace(), { dictation: 'pl-PL' });
  assert.equal(parseWorkspace(structuredClone(chosen)).settings.dictation, 'pl-PL');
  assert.ok(!('dictation' in setSettings(chosen, { dictation: '' }).settings));
  assert.throws(() => setSettings(chosen, { dictation: '../x' }));
});
