import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { dollar, type Plan } from '../../../packages/sync/plan.js';
import { maxelleModels, maxelleSays as says } from '../../../packages/sync/models.js';
import type { Sql } from '../../../packages/sync/service.js';
import { schema } from '../../../packages/sync/testing.js';
import { balance } from './ledger.js';
import { bounds, checkRequest, limitsFrom, modelChat, type ModelParts } from './models.js';
import { costOf, outputWithin, priceList, priceOf } from './prices.js';

const now = Date.UTC(2026, 11, 24);
const flash = priceOf('gemini-3.8-flash', now);
const key = 'our-secret-key';
const words = 'the private words of a person';
const ask = (more: object = {}) => ({
  model: 'gemini-3.8-flash',
  thread: [{ role: 'user', parts: [{ text: words }] }],
  ...more,
});
/** A JPEG header of this size, which is all the check reads. */
const picture = (width: number, height: number) =>
  Buffer.from([
    ...[0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255],
    ...[3, 1, 34, 0, 2, 17, 1, 3, 17, 1, 0xff, 0xd9],
  ]).toString('base64');

const usage = (input: number, output: number, thoughts = 0) => ({
  usageMetadata: {
    promptTokenCount: input,
    candidatesTokenCount: output,
    thoughtsTokenCount: thoughts,
  },
});
const says1 = (text: string, more: object = {}, finishReason?: string) => ({
  candidates: [{ content: { parts: [{ text }] }, ...(finishReason ? { finishReason } : {}) }],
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
  await db.query(
    `insert into maxelle.credits (user_id, source, amount, kind) values ('u1', 'pi', $1, 'topup')`,
    [7 * dollar],
  );
  let turn: Promise<unknown> = Promise.resolve();
  const sent: { url: string; init: RequestInit; body: Record<string, any> }[] = [];
  const kept: Promise<unknown>[] = [];
  const provider = {
    status: 200,
    chunks: [says1('Hi.', usage(100, 10, 5), 'STOP')] as object[],
    /** Keeps the stream open after the chunks until the request is aborted. */
    hang: false,
  };
  const request: typeof fetch = async (url, init) => {
    sent.push({ url: String(url), init: init!, body: JSON.parse(String(init!.body)) });
    if (provider.status !== 200)
      return new Response(`Google says: ${words} ${key}`, { status: provider.status });
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of provider.chunks)
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\r\n\r\n`));
          if (!provider.hang) return controller.close();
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
  return { db, sql, parts, chat, sent, provider, kept, rows };
}
const eventsOf = async (response: Response) =>
  (await response.text())
    .split('\n\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line.slice(6)) as Record<string, any>);

test('prices are whole millionths rounded up, and a new price starts on its day', () => {
  assert.equal(costOf(flash, { input: 1, output: 0 }), 1);
  assert.equal(costOf(flash, { input: 1_000_000, output: 1_000_000 }), 4.5 * dollar);
  assert.equal(costOf(flash, { input: 1000, cached: 600, output: 1 }), 349);
  assert.equal(priceOf('gemini-3.8-flash', Date.UTC(2027, 0, 1) - 1).output, 3750);
  assert.equal(priceOf('gemini-3.8-flash', Date.UTC(2027, 0, 1)).output, 7500);
  assert.equal(priceOf('gemini-3.8-flash', 0), priceList[0]);
  assert.throws(() => priceOf('gemini-4-carbon', now));
  for (const { id } of maxelleModels) assert.ok(priceOf(id, now));
  const budget = costOf(flash, { input: 1000, output: 500 });
  assert.equal(outputWithin(flash, budget, 1000), 500);
  assert.equal(outputWithin(flash, 1, 1_000_000), 0);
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
  assert.ok(seen.inputBound >= 258 * 4 * 3);
  assert.equal(checkRequest(ask({ effort: 'minimal' })).request.effort, 'low');
});

test('an answer streams and is charged by what Google reports', async () => {
  const { chat, sent, sql, rows, provider, kept } = await world();
  provider.chunks = [
    { candidates: [{ content: { parts: [{ text: 'Think.', thought: true }] } }], ...usage(100, 0) },
    says1('Hel', usage(100, 1, 40)),
    says1('lo.', usage(100, 20, 40), 'STOP'),
  ];
  const events = await eventsOf(
    await chat(ask({ system: 'Be kind.', effort: 'high', tools: undefined })),
  );
  await Promise.all(kept);
  const cost = costOf(flash, { input: 100, output: 60 });
  assert.deepEqual(events.at(-1), { end: { charged: cost } });
  assert.deepEqual(
    events.slice(0, -1).map(({ part }) => part.text),
    ['Think.', 'Hel', 'lo.'],
  );
  assert.equal(await balance(sql, 'models', 'u1', now), 7 * dollar - cost);
  const [row] = await rows();
  assert.deepEqual([Number(row!.charged), row!.input_tokens, row!.output_tokens], [cost, 100, 60]);
  assert.ok(Number(row!.held) >= costOf(flash, { input: 100, output: bounds.output }));
  const [{ url, init, body }] = sent as [(typeof sent)[number]];
  assert.ok(url.endsWith('/models/gemini-3.8-flash:streamGenerateContent?alt=sse'));
  assert.equal((init.headers as Record<string, string>)['x-goog-api-key'], key);
  assert.equal(body.generationConfig.maxOutputTokens, bounds.output);
  assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, 'HIGH');
  assert.equal(body.systemInstruction.parts[0].text, 'Be kind.');
  assert.doesNotMatch(JSON.stringify(await rows()), new RegExp(words));
});

test('tools travel both ways with their marks', async () => {
  const { chat, sent, provider } = await world();
  provider.chunks = [
    {
      candidates: [
        {
          content: {
            parts: [{ functionCall: { name: 'look', args: { at: 1 } }, thoughtSignature: 'sig' }],
          },
          finishReason: 'STOP',
        },
      ],
      ...usage(10, 2),
    },
  ];
  const [first] = await eventsOf(
    await chat(ask({ tools: [{ name: 'look', description: 'Look.', inputSchema: { a: 1 } }] })),
  );
  assert.deepEqual(first, { part: { call: { name: 'look', args: { at: 1 } }, signature: 'sig' } });
  await eventsOf(
    await chat(
      ask({
        thread: [
          { role: 'user', parts: [{ text: 'Go.' }] },
          { role: 'model', parts: [first!.part] },
          { role: 'user', parts: [{ result: { name: 'look', text: 'gone', failed: true } }] },
        ],
      }),
    ),
  );
  assert.equal(sent[0]!.body.tools[0].functionDeclarations[0].parametersJsonSchema.a, 1);
  assert.equal(sent[1]!.body.contents[1].parts[0].thoughtSignature, 'sig');
  assert.deepEqual(sent[1]!.body.contents[2].parts[0].functionResponse.response, { error: 'gone' });
});

test('without our key, the plan or credits nothing is sent', async () => {
  const off = await world();
  off.parts.key = undefined;
  await assert.rejects(off.chat(), { status: 503, message: says.unavailable });
  for (const plan of ['basic', 'premium'] as const) {
    const other = await world(plan);
    await assert.rejects(other.chat(), { status: 403, message: says.plan });
    assert.equal(other.sent.length, 0);
  }
  const unknown = await world();
  unknown.parts.plan = async () => undefined;
  await assert.rejects(unknown.chat(), { status: 503 });
  const poor = await world();
  await poor.db.query('update maxelle.credits set amount = 100');
  await assert.rejects(poor.chat(), { status: 402, message: says.credits });
  assert.equal(poor.sent.length + off.sent.length, 0);
});

test('the last credits buy a shorter answer, never a longer one than they pay for', async () => {
  const { chat, db, sent, sql, provider } = await world();
  await db.query('update maxelle.credits set amount = 10000');
  provider.chunks = [says1('Hi.', usage(100, 900_000), 'STOP')];
  await eventsOf(await chat());
  const most = sent[0]!.body.generationConfig.maxOutputTokens;
  const bound = checkRequest(ask()).inputBound;
  assert.ok(most >= bounds.leastOutput && most < bounds.output);
  assert.ok(costOf(flash, { input: bound, output: most }) <= 10_000);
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
    perMinute: 30,
    dayEach: 1_500_000,
    dayAll: 25 * dollar,
  });
});

test('a person who leaves stops Google and pays what was used by then', async () => {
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
    if (report) assert.equal(charged, costOf(flash, { input: 100, output: 7 }));
    else {
      assert.ok(charged > 0 && charged < Number(row!.held));
      assert.equal(Number(row!.cost), Number(row!.held));
    }
    assert.equal(await balance(sql, 'models', 'u1', now), 7 * dollar - charged);
  }
});

test('nothing Google says about a failure reaches the person, and a refusal costs nothing', async (t) => {
  const logged: string[] = [];
  t.mock.method(console, 'error', (...parts: unknown[]) => void logged.push(parts.join(' ')));
  const { chat, provider, sql, rows } = await world();
  for (const [status, message] of [
    [400, says.failed],
    [401, says.failed],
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
    [[{ promptFeedback: { blockReason: 'SAFETY' }, ...usage(5, 0) }], says.declined],
    [[says1('a', usage(5, 1), 'RECITATION')], says.declined],
  ] as const) {
    provider.chunks = [...chunks];
    const events = await eventsOf(await chat());
    assert.deepEqual(events.at(-1), { error: problem });
    assert.doesNotMatch(JSON.stringify(events), new RegExp(`${words}|${key}`));
  }
  assert.doesNotMatch(logged.join(), new RegExp(`${words}|${key}`));
});

test('leaving before Google answered is still charged and the function is held for it', async () => {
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
