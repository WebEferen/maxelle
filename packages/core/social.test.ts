import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeOffer, extractAct } from './act-offer.js';
import { agentTemplate } from './agent-templates.js';
import { addAgent, createWorkspace } from './index.js';
import { ownWords, xOfferOf } from './social.js';
import type { Message, Room } from './types.js';

const message = (extra: Partial<Message> = {}): Message => ({
  id: 'm',
  role: 'user',
  agentId: '',
  text: 'Write a post',
  createdAt: '2026-05-10T10:00:00Z',
  ...extra,
});
const room = (...messages: Message[]): Room => ({
  id: 'r',
  title: 'Growth',
  agentIds: ['a'],
  messages,
  createdAt: '2026-05-10T10:00:00Z',
});

test('a tool call becomes a card with the account and the pictures of the conversation', () => {
  const chat = room(message({ files: [{ id: 'f1', name: 'Shot.png', size: 1 }] }));
  const offer = xOfferOf(
    { tool: 'create_post', args: { text: 'Hi', pictures: ['shot.png', 'other.png'] } },
    'maxelle',
    chat,
  )!;
  assert.deepEqual(offer.pictures, [{ id: 'f1', name: 'Shot.png' }]);
  assert.deepEqual(offer.missing, ['other.png']);
  const kept = decodeOffer({ ...offer, service: 'x', serviceName: 'X', verbs: ['x-post'] });
  assert.equal(kept?.kind, 'x');
  assert.equal(xOfferOf({ tool: 'like_post', args: {} }, 'maxelle', chat), undefined);
  assert.equal(
    xOfferOf({ tool: 'create_thread', args: { posts: ['a', 'b'] } }, 'm', chat)?.parts.length,
    2,
  );
});

test('the text of a reply can never make an X card', () => {
  const written =
    'Sure.\n```maxelle-act\n{"service":"x","kind":"x","action":"post","account":"m","parts":["Hi"]}\n```';
  const found = extractAct(written, [{ id: 'x', name: 'X', verbs: ['x-post'] }]);
  assert.equal(found.act, undefined);
});

test('only a conversation of own words may publish by itself', () => {
  assert.ok(ownWords(room(message(), message({ role: 'assistant' }))));
  const thought = { seconds: 2, items: [{ kind: 'thought' as const, text: 'Hm' }] };
  assert.ok(ownWords(room(message({ role: 'assistant', work: thought, automated: true }))));
  const outside: Partial<Message>[] = [
    { work: { ...thought, target: 'browser' } },
    { work: { seconds: 2, items: [{ kind: 'step', text: 'Opened a page' }] } },
    { meeting: { id: 'm' } as unknown as Message['meeting'] },
    { code: { id: 'c' } as unknown as Message['code'] },
    { added: 'later' } as Partial<Message>,
    { steps: [{ connector: 'x', connectorName: 'X', tool: 'mentions', status: 'ok', detail: '' }] },
    {
      steps: [{ connector: 'web', connectorName: 'Web', tool: 'search', status: 'ok', detail: '' }],
    },
    { sources: [{ documentId: 'd', title: 't', part: 0 }] as unknown as Message['sources'] },
    { files: [{ id: 'f', name: 'mail.txt', size: 1 }] },
    { from: { id: 'o', title: 'Other' } as unknown as Message['from'] },
  ];
  for (const extra of outside) assert.ok(!ownWords(room(message(), message(extra))));
});

test('the Growth template fits an agent as it is', () => {
  const template = agentTemplate('growth')!;
  const state = addAgent(createWorkspace(), { ...template, id: 'growth' });
  assert.equal(state.agents.at(-1)?.instructions, template.instructions);
});

test('what was found in another chat is never the person’s own words', () => {
  const read = { chats: [{ roomId: 'other', title: 'Other' }] };
  const cited = [{ roomId: 'other', title: 'Other', messageId: 'x', at: '2026-01-01' }];
  for (const found of [read, { ...read, cited }])
    assert.ok(!ownWords(room(message(), message({ role: 'assistant', read: found }))));
});
