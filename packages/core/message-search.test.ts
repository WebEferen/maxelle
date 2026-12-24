import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as core from './index.js';
import { divide, passage, searchMessages } from './message-search.js';
import type { Message, Workspace } from './types.js';

const filler = [
  'Dzisiaj omawiamy zwykłe sprawy zespołu i plan na kolejny tydzień.',
  'Jasne, zapisałem to i wrócę do tematu jutro rano.',
  'Can you check the draft of the newsletter before Friday?',
  'Sure, the draft looks fine, only the footer needs a small change.',
];

/** 6000 messages, four a day, with a few facts hidden far back. */
function long(count = 6000): Message[] {
  const start = Date.parse('2025-01-01T08:00:00.000Z');
  const messages: Message[] = Array.from({ length: count }, (_, index) => ({
    id: 'm' + index,
    role: index % 2 ? 'assistant' : 'user',
    ...(index % 2 ? { agentId: 'maxelle' } : {}),
    text: `${filler[index % 4]} (${index})`,
    createdAt: new Date(
      start + Math.floor(index / 4) * 86_400_000 + (index % 4) * 60_000,
    ).toISOString(),
  })) as Message[];
  const set = (back: number, text: string) => (messages[count - back]!.text = text);
  set(5000, 'Jaką zaliczkę za salę weselną ustaliliśmy z hotelem Różany?');
  set(4999, 'Zaliczka wynosi 4 200 zł i trzeba ją wpłacić do końca marca.');
  set(3000, 'We agreed with Marlena that the warehouse contract ends in October.');
  set(2000, 'Akapit o niczym. '.repeat(400) + 'Hasło do bramy to "zielony bocian" i nic więcej.');
  return messages;
}

function workspace(messages: Message[]): Workspace {
  let state: Workspace = core.createWorkspace();
  for (const [id, title] of [
    ['here', 'Now'],
    ['big', 'Wesele'],
    ['other', 'Sekrety'],
  ] as const)
    state = core.createRoom(state, { id, title, agentIds: ['maxelle'] });
  state = core.addMessage(state, 'other', {
    id: 'secret',
    role: 'user',
    text: 'Zaliczka dla hotelu: tajne 9999 zł',
  });
  return {
    ...state,
    rooms: state.rooms.map((room) => (room.id === 'big' ? { ...room, messages } : room)),
  };
}
const big = (state: Workspace) => state.rooms.filter((room) => room.id === 'big');
const block = (value: unknown) => '```maxelle-read\n' + JSON.stringify(value) + '\n```';

test('inflected words, numbers, names, days and phrases are found far back', () => {
  const messages = long();
  const first = (query: string) => searchMessages(messages, query).hits[0]?.index;
  assert.ok([1000, 1001].includes(first('ile wynosi zaliczka za sale weselne')!));
  assert.ok([1000, 1001].includes(first('zaliczki w hotelu')!));
  assert.equal(first('4200 zł'), 1001);
  assert.equal(first('when do warehouse contracts end, ask Marlena'), 3000);
  assert.equal(first('„zielony bocian”'), 4000);
  const day = messages[1000]!.createdAt.slice(0, 10);
  assert.equal(messages[first(`co było ${day}`)!]!.createdAt.slice(0, 10), day);
  assert.equal(first('spadochron'), undefined);
  assert.equal(first('co to jest'), undefined);
});

test('a phrase deep in a long message is shown', () => {
  const messages = long();
  const found = searchMessages(messages, 'hasło do bramy');
  const shown = passage(messages[4000]!.text, found, 300);
  assert.ok(shown.includes('zielony bocian') && shown.length <= 302);
});

test('stretches cover the chat in order and are never more than asked for', () => {
  const messages = long();
  const cut = divide(messages, 0, messages.length, 12);
  assert.ok(cut.length <= 12);
  assert.equal(cut[0]!.from, 0);
  assert.equal(cut.at(-1)!.to, messages.length);
  cut.slice(1).forEach(({ from }, index) => assert.equal(from, cut[index]!.to));
});

test('a long named chat gives passages, newest messages and an outline inside the limit', () => {
  const state = workspace(long());
  const given = core.chatContext(state, big(state), {
    question: 'Jaka była zaliczka za salę w #Wesele?',
  })!;
  assert.match(given.data, /4 200 zł/);
  assert.match(given.data, /Jaką zaliczkę/);
  assert.match(given.data, /\(5999\)/);
  assert.match(given.data, /c1\.1 2025-01-01/);
  // The outline reaches the end of the chat.
  assert.match(
    given.data,
    new RegExp(`c1\\.\\d+ \\S+ to ${long().at(-1)!.createdAt.slice(0, 10)}`),
  );
  assert.doesNotMatch(given.data, /9999 zł/);
  assert.ok(given.data.length < core.chatLimits.total + 2000, String(given.data.length));
  assert.match(given.read.chats[0]!.messageId!, /^m100[01]$/);
  assert.deepEqual(core.decodeRead(given.read), given.read);
  const local = core.chatContext(state, big(state), { limit: core.chatLimits.localTotal })!;
  assert.ok(local.data.length < core.chatLimits.localTotal + 2000);
});

test('the agent searches again and opens stretches, only in named chats and inside the budget', async () => {
  const state = workspace(long());
  let rooms = big(state);
  const reading = core.chatContext(state, rooms, { question: 'Co słychać?' })!;
  assert.doesNotMatch(reading.data, /4 200/);
  const reader = core.knowledgeReader({
    state: () => state,
    agentId: 'maxelle',
    question: 'Co słychać?',
    marker: 'm',
    load: async () => [],
    chats: core.chatSource({ state: () => state, rooms: () => rooms, reading }),
  });
  assert.ok(await reader.prepare());
  assert.match(reader.context()!.instruction, /"search"/);
  assert.doesNotMatch(reader.context()!.instruction, /documents/);
  assert.ok(reader.take(block({ search: 'zaliczka hotel', parts: ['c2.1', 'other'] })));
  let { data } = reader.context()!;
  assert.match(data, /4 200 zł/);
  assert.doesNotMatch(data, /9999/);
  assert.match(data, /"c2\.1" is not available/);
  assert.ok(data.length < 9000);
  assert.ok(reader.take(block({ parts: ['c1.1'] })));
  assert.ok(reader.take(block({ parts: ['c1.2', 'c1.3', 'c1.4', 'c1.5'] })));
  ({ data } = reader.context()!);
  assert.ok(reading.used + data.length < core.knowledgeLimits.reply + 4000, String(data.length));
  assert.ok(reader.take(block({ search: 'bocian' })));
  assert.ok(reader.take(block({ search: 'bocian' })));
  assert.ok(!reader.take(block({ search: 'bocian' })), 'five asks at most for long chats');
  assert.match(reader.context()!.instruction, /cannot ask for more/);
  rooms = [];
  assert.equal(reader.context(), undefined);
});

test('a chat that may not be read any more gives nothing', async () => {
  const state = workspace(long());
  let rooms = big(state);
  const reading = core.chatContext(state, rooms)!;
  const source = core.chatSource({ state: () => state, rooms: () => rooms, reading });
  rooms = [];
  const notes: string[] = [];
  assert.equal(source.take(['c1.1'], 'zaliczka', 20_000, notes), 0);
  assert.equal(source.text(), '');
  assert.match(notes[0]!, /not available/);
});

test('recall and the list of conversations use the same search', () => {
  const state = workspace(long());
  assert.equal(core.findConversations(state, 'here', 'weselnej sali zaliczka Różany')[0], 'big');
  const text = core.recallExcerpts(state, {
    state: 'allowed',
    query: 'zaliczka sala weselna',
    roomIds: ['big'],
  });
  assert.match(text, /4 200 zł/);
  assert.ok(text.length < 7000);
});

test('who, when and what kind narrow a search, and a message id opens what is tied to it', () => {
  const list = long();
  const put = (index: number, patch: Partial<Message>) =>
    (list[index] = { ...list[index]!, ...patch });
  put(1500, { role: 'user', text: 'Ustalamy, że tort zamawiamy w cukierni Malina.' });
  put(1501, { text: 'Zapisane. Menu: https://example.com/menu' });
  put(4500, { text: 'Link do menu jeszcze raz: https://example.com/menu' });
  const state = workspace(list);
  const rooms = big(state);
  const reading = core.chatContext(state, rooms, { question: 'Co słychać?' })!;
  const source = core.chatSource({ state: () => state, rooms: () => rooms, reading });
  const month = list[1500]!.createdAt.slice(0, 7);
  const notes: string[] = [];
  source.take([], '', 20_000, notes, { kind: 'decision', from: month, to: month });
  assert.match(source.text(), /\[c1#1501\][^\\]*cukierni Malina/);
  source.take(['c1#1502'], '', 20_000, notes);
  assert.match(source.text(), /around c1#1502\. Tied to it:[^\\]*same link c1#4501/);
  assert.deepEqual(notes, []);
  source.take(['c1#999999'], '', 20_000, notes);
  assert.match(notes[0]!, /not available/);

  const { text, cited } = core.takeCitations(
    state,
    reading.chats,
    source.shown,
    'Tort zamawiamy w Malinie [c1#1501, c1#4501]. Reszta [c1#3000] [c7#1].',
  );
  assert.equal(text, 'Tort zamawiamy w Malinie. Reszta.');
  assert.deepEqual(
    cited.map((entry) => entry.messageId),
    [list[1500]!.id, list[4500]!.id],
  );
  const read = { ...reading.read, cited };
  assert.deepEqual(core.decodeRead(read), read);
});

test('a message is known for what it is, by rules', () => {
  const message = (text: string) => ({
    id: 'x',
    role: 'user' as const,
    agentId: '',
    text,
    createdAt: '2026-01-01T10:00:00.000Z',
  });
  const kinds = (text: string) => [...core.kindsOf(message(text))].sort();
  assert.deepEqual(kinds('We decided to ship on Friday.'), ['decision']);
  assert.deepEqual(kinds('Zdecydowaliśmy: jedziemy pociągiem.'), ['decision']);
  assert.deepEqual(kinds('Do zrobienia: wysłać fakturę'), ['task']);
  assert.deepEqual(kinds('Widziałeś https://example.com?'), ['link', 'question']);
  assert.deepEqual(kinds('Dzień dobry'), []);
});
