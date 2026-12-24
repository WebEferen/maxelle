import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry, type ToolAccess } from '../providers/registry.js';
import { maxelleSays as says, type ChatRequest } from '../sync/models.js';
import { maxelleAdapter } from './maxelle-models.js';

const stream = (...events: object[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
const usual = {
  provider: 'maxelle',
  model: 'auto',
  messages: [
    { role: 'system', content: 'Be kind.' },
    { role: 'user', content: 'Hello', images: [{ name: 'a.jpg', data: 'abc' }] },
    { role: 'assistant', content: 'Hi.' },
    { role: 'user', content: 'Again' },
  ],
};
function registry(...answers: Response[]) {
  const sent: ChatRequest[] = [];
  const models = async (body: ChatRequest) => {
    sent.push(structuredClone(body));
    return answers.shift()!;
  };
  return { sent, registry: createRegistry([maxelleAdapter({ models })]) };
}

test('a reply streams, with its reasoning apart', async () => {
  const { registry: models, sent } = registry(
    stream(
      { part: { text: 'Think.', thought: true } },
      { part: { text: 'Hel' } },
      { part: { text: 'lo.' } },
      { end: { charged: 5 } },
    ),
  );
  const seen: string[] = [];
  const thought: string[] = [];
  const reply = await models.reply(usual, {
    onText: (text) => seen.push(text),
    onThought: (text) => thought.push(text),
  });
  assert.equal(reply.text, 'Hello.');
  assert.deepEqual(seen, ['Hel', 'Hello.']);
  assert.deepEqual(thought, ['Think.']);
  assert.equal(sent[0]!.system, 'Be kind.');
  assert.deepEqual(
    sent[0]!.thread.map(({ role, parts }) => [role, parts.length]),
    [
      ['user', 2],
      ['model', 1],
      ['user', 1],
    ],
  );
});

test('tools are called, and their results and marks go back', async () => {
  const call = { call: { id: 'c1', name: 'look', args: { at: 1 } }, signature: 'sig' };
  const { registry: models, sent } = registry(
    stream({ part: call }, { end: {} }),
    stream({ part: { text: 'Seen.' } }, { end: {} }),
  );
  const called: unknown[] = [];
  const tools: ToolAccess = {
    url: '',
    token: '',
    list: [{ name: 'look', description: 'Look.', inputSchema: { type: 'object' } }],
    async call(name, args) {
      called.push([name, args]);
      return { text: 'a door', image: 'xyz' };
    },
  };
  assert.equal((await models.reply(usual, { tools })).text, 'Seen.');
  assert.deepEqual(called, [['look', { at: 1 }]]);
  assert.equal(sent[1]!.tools![0]!.name, 'look');
  assert.deepEqual(sent[1]!.thread.slice(-2), [
    { role: 'model', parts: [call] },
    {
      role: 'user',
      parts: [{ result: { id: 'c1', name: 'look', text: 'a door' } }, { image: 'xyz' }],
    },
  ]);
});

const access = (call: ToolAccess['call']): ToolAccess => ({
  url: '',
  token: '',
  list: [{ name: 'look', description: 'Look.', inputSchema: { type: 'object' } }],
  call,
});
const calls = (name: string) =>
  stream({ part: { text: 'Half.' } }, { part: { call: { id: 'c', name, args: {} } } }, { end: {} });
const says1 = (text: string) => stream({ part: { text } }, { end: {} });

test('the fast model may hand the work over once, and leaves nothing of its own behind', async () => {
  const { registry: models, sent } = registry(calls('use_stronger_model'), says1('Solved.'));
  assert.equal((await models.reply(usual)).text, 'Solved.');
  assert.deepEqual(
    sent.map(({ model, tools }) => [model, tools?.map(({ name }) => name)]),
    [
      ['fast', ['use_stronger_model']],
      ['strong', undefined],
    ],
  );
  assert.deepEqual(sent[1]!.thread, sent[0]!.thread);
});

test('three failed steps in a row bring the strong model, a chosen one stays', async () => {
  for (const [model, last] of [
    ['auto', 'strong'],
    ['fast', 'fast'],
  ] as const) {
    const look = () => calls('look');
    const { registry: models, sent } = registry(look(), look(), look(), says1('Done.'));
    const tools = access(async () => ({ text: 'no', failed: true }));
    await models.reply({ ...usual, model }, { tools });
    assert.deepEqual(
      sent.map((body) => body.model),
      ['fast', 'fast', 'fast', last],
    );
  }
  const { registry: models, sent } = registry(says1('Done.'));
  await models.reply({ ...usual, model: 'strong' });
  assert.deepEqual([sent[0]!.model, sent[0]!.tools], ['strong', undefined]);
});

test('only the service’s own words reach the person', async () => {
  for (const [answer, message] of [
    [Response.json({ error: says.credits }, { status: 402 }), says.credits],
    [Response.json({ error: 'stack trace' }, { status: 500 }), says.failed],
    [Response.json({ error: 'Sign in again.' }, { status: 401 }), says.signIn],
    [stream({ part: { text: 'a' } }, { error: says.declined }), says.declined],
    [stream({ part: { text: 'a' } }), says.failed],
  ] as const)
    await assert.rejects(registry(answer).registry.reply(usual), { message });
});
