import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { dollar, type Plan } from '../../../packages/sync/plan.js';
import { maxelleSays as says } from '../../../packages/sync/models.js';
import type { Sql } from '../../../packages/sync/service.js';
import { schema } from '../../../packages/sync/testing.js';
import { balance, grantMonth, quotaLeft } from './ledger.js';
import { bounds, checkRequest, limitsFrom, modelChat, routes, type ModelParts } from './models.js';
import { costOf, outputWithin, priceList, priceOf } from './prices.js';

const now = Date.UTC(2026, 11, 24);
const luna = 'openai/gpt-6-luna';
const light = priceOf(luna, now);
const key = 'our-secret-key';
const words = 'the private words of a person';
const ask = (more: object = {}) => ({
  model: 'fast',
  thread: [{ role: 'user', parts: [{ text: words }] }],
  ...more,
});
/** A JPEG header of this size, which is all the check reads. */
const picture = (width: number, height: number) =>
  Buffer.from([
    ...[0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255],
    ...[3, 1, 34, 0, 2, 17, 1, 3, 17, 1, 0xff, 0xd9],
  ]).toString('base64');

const usage = (input: number, output: number, more: object = {}) => ({
  usage: { prompt_tokens: input, completion_tokens: output, ...more },
});
const delta = (part: object, finish?: string) => ({
  model: luna,
  choices: [{ delta: part, finish_reason: finish ?? null }],
});
const says1 = (text: string, more: object = {}, finish?: string) => ({
  ...delta({ content: text }, finish),
  ...more,
});

async function world(plan: Plan | undefined = 'ultimate') {
  const db = new PGlite();
  await db.exec(schema);
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  /** Leaves this much of the month's quota. */
  const leaves = async (amount: number) => {
    await grantMonth(sql, 'models', 'u1', 'ultimate', now);
    await db.query(
      `insert into maxelle.credits (user_id, source, amount, kind, drawn_from)
       values ('u1', 'spent', $1, 'refund', 'monthly:u1:2026-12')`,
      [amount - 7 * dollar],
    );
  };
  let turn: Promise<unknown> = Promise.resolve();
  const sent: { url: string; init: RequestInit; body: Record<string, any> }[] = [];
  const kept: Promise<unknown>[] = [];
  const provider = {
    status: 200,
    chunks: [says1('Hi.', usage(100, 15), 'stop')] as object[],
    /** Keeps the stream open after the chunks until the request is aborted. */
    hang: false,
  };
  const request: typeof fetch = async (url, init) => {
    sent.push({ url: String(url), init: init!, body: JSON.parse(String(init!.body)) });
    if (provider.status !== 200)
      return new Response(`The provider says: ${words} ${key}`, { status: provider.status });
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of provider.chunks)
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\r\n\r\n`));
          if (!provider.hang) {
            controller.enqueue(encoder.encode('data: [DONE]\r\n\r\n'));
            return controller.close();
          }
          init!.signal!.addEventListener('abort', () => controller.error(new Error('aborted')));
        },
      }),
    );
  };
  const parts: ModelParts = {
    key,
    database: (work) => {
      const next = turn.then(() => work(sql));
      turn = next.catch(() => {});
      return next;
    },
    plan: async () => plan,
    limits: limitsFrom({}),
    request,
    keep: (work) => void kept.push(work),
    now: () => now,
  };
  const chat = (input: unknown = ask(), left = new AbortController().signal) =>
    modelChat(parts, 'u1', input, left);
  const rows = async () =>
    (await db.query<Record<string, unknown>>('select * from maxelle.usage')).rows;
  return { db, leaves, sql, parts, chat, sent, provider, kept, rows };
}
const eventsOf = async (response: Response) =>
  (await response.text())
    .split('\n\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line.slice(6)) as Record<string, any>);

test('prices are whole millionths rounded up', () => {
  assert.equal(costOf(light, { input: 1, output: 0 }), 1);
  assert.equal(costOf(light, { input: 1_000_000, output: 1_000_000 }), 0.625 * dollar);
  assert.equal(costOf(light, { input: 1000, cached: 600, output: 10 }), 61);
  assert.equal(priceOf(luna, 0), priceList[0]);
  assert.throws(() => priceOf('gemini-4-carbon', now));
  for (const { model } of Object.values(routes)) assert.ok(priceOf(model, now));
  const budget = costOf(light, { input: 1000, output: 500 });
  assert.equal(outputWithin(light, budget, 1000), 500);
  assert.equal(outputWithin(light, 1, 1_000_000), 0);
});

test('only known fields of known models within the sizes go on', () => {
  const checked = checkRequest(ask({ apiKey: 'x', tools: undefined, extra: 1 }));
  assert.deepEqual(Object.keys(checked.request).sort(), ['model', 'thread']);
  assert.ok(checked.inputBound >= words.length);
  const user = (part: object) => ask({ thread: [{ role: 'user', parts: [part] }] });
  for (const bad of [
    null,
    ask({ model: 'gemini-4-carbon' }),
    ask({ thread: [] }),
    ask({ thread: [{ role: 'system', parts: [{ text: 'a' }] }] }),
    user({ fileData: { fileUri: 'https://x' } }),
    user({ call: { name: 'a', args: {} } }),
    user({ image: 'bm90IGEgcGljdHVyZQ==' }),
    ask({ tools: [{ name: 'bad name', description: '', inputSchema: {} }] }),
  ])
    assert.throws(() => checkRequest(bad), { status: 400 }, JSON.stringify(bad));
  for (const big of [
    ask({ system: 'a'.repeat(bounds.textBytes) }),
    user({ image: picture(8000, 100) }),
    ask({ thread: [{ role: 'user', parts: Array(9).fill({ image: picture(10, 10) }) }] }),
    ask({ thread: Array(bounds.turns + 1).fill({ role: 'user', parts: [{ text: 'a' }] }) }),
  ])
    assert.throws(() => checkRequest(big), { status: 413 });
  const seen = checkRequest(user({ image: picture(3000, 2000) }));
  assert.ok(seen.inputBound >= 6000);
  // The app from before the plan quota sends the names of Gemini models.
  for (const [model, runs] of [
    ['auto', 'fast'],
    ['strong', 'strong'],
    ['gemini-3.8-flash', 'fast'],
    ['gemini-3.5-flash-lite', 'fast'],
  ])
    assert.equal(checkRequest(ask({ model })).request.model, runs);
});

test('an answer streams and is charged by what the Gateway took', async () => {
  const { chat, sent, sql, rows, provider, kept } = await world();
  provider.chunks = [
    delta({ reasoning: 'Think.' }),
    delta({ content: 'Hel' }),
    delta({ content: 'lo.' }, 'stop'),
    { choices: [], ...usage(100, 60, { cost: 0.00004, gateway_cost: 0.0001401 }) },
  ];
  const events = await eventsOf(await chat(ask({ system: 'Be kind.', tools: undefined })));
  await Promise.all(kept);
  assert.deepEqual(events.at(-1), { end: { charged: 141 } });
  assert.deepEqual(
    events.slice(0, -1).map(({ part }) => part.text),
    ['Think.', 'Hel', 'lo.'],
  );
  assert.equal(await balance(sql, 'models', 'u1', now), 7 * dollar - 141);
  const [row] = await rows();
  assert.deepEqual([Number(row!.charged), row!.input_tokens, row!.output_tokens], [141, 100, 60]);
  assert.ok(Number(row!.held) >= costOf(light, { input: 100, output: bounds.output }));
  const [{ url, init, body }] = sent as [(typeof sent)[number]];
  assert.equal(url, 'https://ai-gateway.vercel.sh/v1/chat/completions');
  assert.equal((init.headers as Record<string, string>).Authorization, 'Bearer ' + key);
  assert.equal(body.model, luna);
  assert.equal(body.max_tokens, bounds.output);
  assert.deepEqual(body.messages[0], { role: 'system', content: 'Be kind.' });
  // Nobody on the way may keep or learn from what a person writes.
  assert.equal(body.providerOptions.gateway.zeroDataRetention, true);
  assert.equal(body.providerOptions.gateway.disallowPromptTraining, true);
  assert.doesNotMatch(JSON.stringify(await rows()), new RegExp(words));
});

test('tools travel both ways, and a mark goes back only to the model that made it', async () => {
  const { chat, sent, provider } = await world();
  const detail = { type: 'reasoning.encrypted', data: 'sealed', id: 'r1' };
  const piece = (id: string | undefined, name: string | undefined, args: string) =>
    delta({ tool_calls: [{ index: 0, id, function: { name, arguments: args } }] });
  provider.chunks = [
    delta({ reasoning_details: [detail] }),
    piece('c1', 'look', '{"a'),
    piece(undefined, undefined, 't":1}'),
    { ...delta({}, 'tool_calls'), ...usage(10, 2) },
  ];
  const events = await eventsOf(
    await chat(ask({ tools: [{ name: 'look', description: 'Look.', inputSchema: { a: 1 } }] })),
  );
  assert.deepEqual(events[1], { part: { call: { id: 'c1', name: 'look', args: { at: 1 } } } });
  const thread = [
    { role: 'user', parts: [{ text: 'Go.' }] },
    { role: 'model', parts: [events[0]!.part, events[1]!.part] },
    {
      role: 'user',
      parts: [
        { result: { id: 'c1', name: 'look', text: 'gone', failed: true } },
        { image: picture(10, 10) },
      ],
    },
  ];
  await eventsOf(await chat(ask({ thread })));
  await eventsOf(await chat(ask({ thread, model: 'strong' })));
  assert.equal(sent[0]!.body.tools[0].function.parameters.a, 1);
  const [, same, result, view] = sent[1]!.body.messages;
  assert.deepEqual(same.reasoning_details, [detail]);
  assert.equal(same.tool_calls[0].function.arguments, '{"at":1}');
  assert.deepEqual(result, { role: 'tool', tool_call_id: 'c1', content: 'Error: gone' });
  assert.match(view.content[0].image_url.url, /^data:image\/jpeg;base64,/);
  assert.equal(sent[2]!.body.model, routes.strong.model);
  assert.equal(sent[2]!.body.messages[1].reasoning_details, undefined);
});

test('half a tool call is a failure, not a call', async () => {
  const { chat, provider } = await world();
  provider.chunks = [
    delta({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'rm', arguments: '{"a' } }] }),
    { ...delta({}, 'length'), ...usage(10, 2) },
  ];
  assert.deepEqual(await eventsOf(await chat()), [{ error: says.failed }]);
});

test('Premium has its own quota, and bought credits go on when it is used up', async () => {
  const { chat, db, sql, kept } = await world('premium');
  await eventsOf(await chat());
  await Promise.all(kept);
  const left = await balance(sql, 'models', 'u1', now);
  assert.ok(left < 2 * dollar && left > 1.99 * dollar);
  await db.query(
    `insert into maxelle.credits (user_id, source, amount, kind) values ('u1', 'pi', $1, 'topup')`,
    [6 * dollar],
  );
  assert.deepEqual(await quotaLeft(sql, 'u1', 'premium', now), { left, of: 2 * dollar });
  assert.equal(await balance(sql, 'models', 'u1', now), left + 6 * dollar);
  // The quota of a month ends with it. What was bought stays.
  const january = Date.UTC(2027, 0, 1);
  assert.equal(await balance(sql, 'models', 'u1', january), 6 * dollar);
  assert.equal((await quotaLeft(sql, 'u1', 'premium', january))!.left, 2 * dollar);
});

test('without our key, the plan or credits nothing is sent', async () => {
  const off = await world();
  off.parts.key = undefined;
  await assert.rejects(off.chat(), { status: 503, message: says.unavailable });
  const basic = await world('basic');
  await assert.rejects(basic.chat(), { status: 403, message: says.plan });
  assert.equal(basic.sent.length, 0);
  const unknown = await world();
  unknown.parts.plan = async () => undefined;
  await assert.rejects(unknown.chat(), { status: 503 });
  const poor = await world();
  await poor.leaves(100);
  await assert.rejects(poor.chat(), { status: 402, message: says.credits });
  assert.equal(poor.sent.length + off.sent.length, 0);
});

test('the last credits buy a shorter answer, never a longer one than they pay for', async () => {
  const { chat, leaves, sent, sql, provider } = await world();
  await leaves(2000);
  provider.chunks = [says1('Hi.', usage(100, 900_000), 'stop')];
  await eventsOf(await chat());
  const most = sent[0]!.body.max_tokens;
  const bound = checkRequest(ask()).inputBound;
  assert.ok(most >= bounds.leastOutput && most < bounds.output);
  assert.ok(costOf(light, { input: bound, output: most }) <= 2000);
  // Even a wrong report cannot take more than was reserved.
  assert.equal(await balance(sql, 'models', 'u1', now), 0);
});

test('a third request at once waits, and the ceiling of a day holds', async () => {
  const { chat, parts, provider } = await world();
  provider.hang = true;
  const leave = new AbortController();
  const open = [await chat(ask(), leave.signal), await chat(ask(), leave.signal)];
  await assert.rejects(chat(), { status: 429, message: says.atOnce });
  leave.abort();
  await Promise.all(open.map((response) => response.body!.cancel()));
  parts.limits = { ...parts.limits, dayEach: 0 };
  await assert.rejects(chat(), { status: 429, message: says.dayEach });
  parts.limits = { ...limitsFrom({}), dayAll: 0 };
  await assert.rejects(chat(), { status: 503, message: says.dayAll });
  assert.deepEqual(limitsFrom({ MODELS_DAILY_USD: '1.5', MODELS_DAILY_USD_ALL: 'x' }), {
    atOnce: 2,
    perMinute: 120,
    dayEach: 1_500_000,
    dayAll: 25 * dollar,
  });
});

test('a person who leaves stops the model and pays what was used by then', async () => {
  for (const report of [true, false]) {
    const { chat, sent, provider, kept, rows, sql } = await world();
    provider.hang = true;
    provider.chunks = [says1('Half', report ? usage(100, 7) : {})];
    const leave = new AbortController();
    const response = await chat(ask(), leave.signal);
    await response.body!.getReader().read();
    leave.abort();
    await Promise.all(kept);
    assert.equal(sent[0]!.init.signal!.aborted, true);
    const [row] = await rows();
    const charged = Number(row!.charged);
    if (report) assert.equal(charged, costOf(light, { input: 100, output: 7 }));
    else {
      assert.ok(charged > 0 && charged < Number(row!.held));
      assert.equal(Number(row!.cost), Number(row!.held));
    }
    assert.equal(await balance(sql, 'models', 'u1', now), 7 * dollar - charged);
  }
});

test('nothing a provider says about a failure reaches the person, and a refusal costs nothing', async (t) => {
  const logged: string[] = [];
  t.mock.method(console, 'error', (...parts: unknown[]) => void logged.push(parts.join(' ')));
  const { chat, provider, sql, rows } = await world();
  for (const [status, message] of [
    [400, says.failed],
    [401, says.failed],
    [402, says.unavailable],
    [429, says.busy],
    [500, says.failed],
  ] as const) {
    provider.status = status;
    await assert.rejects(chat(), { message });
  }
  assert.equal(await balance(sql, 'models', 'u1', now), 7 * dollar);
  assert.ok((await rows()).every((row) => Number(row.cost) === 0 && row.ended_at));
  provider.status = 200;
  for (const [chunks, problem] of [
    [[{ error: { message: words + key } }], says.failed],
    [[says1('a', usage(5, 1))], says.failed],
    [[says1('a', usage(5, 1), 'content_filter')], says.declined],
  ] as const) {
    provider.chunks = [...chunks];
    const events = await eventsOf(await chat());
    assert.deepEqual(events.at(-1), { error: problem });
    assert.doesNotMatch(JSON.stringify(events), new RegExp(`${words}|${key}`));
  }
  assert.doesNotMatch(logged.join(), new RegExp(`${words}|${key}`));
});

test('leaving before an answer is still charged and the function is held for it', async () => {
  const { chat, parts, kept, rows } = await world();
  const leave = new AbortController();
  parts.request = async (_url, init) => {
    leave.abort();
    assert.equal(init!.signal!.aborted, true);
    throw new Error('aborted');
  };
  await assert.rejects(chat(ask(), leave.signal), { message: says.failed });
  assert.equal(kept.length, 1);
  await kept[0];
  assert.ok(Number((await rows())[0]!.charged) > 0);
});
