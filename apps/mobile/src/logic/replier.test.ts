import test from 'node:test';
import assert from 'node:assert/strict';
import { say } from './chat.js';
import { Replier } from './replier.js';
import { PhoneStore } from './store.js';
import type { Options } from './provider.js';

const events = (...data: unknown[]) =>
  data.map((entry) => `data: ${JSON.stringify(entry)}\n\n`).join('');
const answer = (text: string) =>
  new Response(
    events(
      { type: 'content_block_delta', delta: { type: 'text_delta', text } },
      { type: 'message_stop' },
    ),
    { headers: { 'content-type': 'text/event-stream' } },
  );

async function phone(fetch: Options['fetch'], key: string | null = 'sk-test-key') {
  const store = new PhoneStore({ read: async () => null, write: async () => {} });
  await store.load();
  await store.update((workspace) => ({
    ...workspace,
    settings: { ...workspace.settings, provider: 'anthropic', model: 'claude-opus-5-6' },
  }));
  const replier = new Replier({ store, key: async () => key, fetch });
  let roomId = '';
  let answering: string[] = [];
  await store.update((workspace) => {
    const said = say(workspace, '', '@Mira and @Niko, hello');
    roomId = said.roomId;
    answering = said.answering;
    return said.workspace;
  });
  const messages = () => store.view.workspace.rooms[0]!.messages;
  return { store, replier, roomId, answering, messages };
}

test('named agents answer one after another', async () => {
  const bodies: string[] = [];
  const { replier, roomId, answering, messages } = await phone(async (_url, init) => {
    bodies.push(String(init?.body));
    return answer(`Reply ${bodies.length}`);
  });
  await replier.answer(roomId, answering);
  assert.deepEqual(
    messages()
      .slice(1)
      .map((message) => [message.agentId, message.text]),
    [
      ['mira', 'Reply 1'],
      ['niko', 'Reply 2'],
    ],
  );
  assert.match(bodies[1]!, /Reply 1/);
  assert.deepEqual(replier.snapshot()[roomId], {});
});

test('a failure keeps who is left, and asking again finishes', async () => {
  let calls = 0;
  const { replier, roomId, answering, messages } = await phone(async () => {
    calls += 1;
    return calls === 2 ? new Response('broken', { status: 500 }) : answer('Fine');
  });
  await replier.answer(roomId, answering);
  const trouble = replier.snapshot()[roomId]!.trouble!;
  assert.deepEqual(trouble.agentIds, ['niko']);
  assert.equal(trouble.needsKey, false);
  assert.equal(messages().length, 2);
  await replier.answer(roomId, trouble.agentIds);
  assert.equal(messages().at(-1)?.agentId, 'niko');
});

test('without a key nothing is sent', async () => {
  const { replier, roomId, answering, messages } = await phone(async () => {
    throw new Error('must not be called');
  }, null);
  await replier.answer(roomId, answering);
  assert.equal(replier.snapshot()[roomId]?.trouble?.needsKey, true);
  assert.equal(messages().length, 1);
});

test('stopping a reply saves nothing of it', async () => {
  let started: () => void;
  const waiting = new Promise<void>((resolve) => (started = resolve));
  const { replier, roomId, answering, messages } = await phone(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        started();
      }),
  );
  const done = replier.answer(roomId, answering);
  await waiting;
  replier.stop(roomId);
  await done;
  assert.equal(messages().length, 1);
  assert.equal(replier.snapshot()[roomId]?.replying, undefined);
});
