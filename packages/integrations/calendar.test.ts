import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { calendarScripts, type ScriptRunner } from './apple.js';
import { byDay, createCalendarSync, type ReadEvent } from './calendar.js';
import { createGoogleActs } from './google-act.js';
import type { McpConnection } from './mcp.js';

const now = () => new Date(2026, 0, 5, 8, 0);
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 0, day, hour, minute).getTime();
const raw = { key: 'k', title: 'Trip', calendar: 'Work', place: '', link: '' };

async function folder(t: { after(work: () => Promise<void>): void }) {
  const dir = await mkdtemp(join(tmpdir(), 'maxelle-calendar-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('events over midnight and several days are split into days', () => {
  const found = byDay([{ ...raw, from: at(5, 22), to: at(7, 1) }], now());
  assert.deepEqual(
    found.map(({ date, start, end, allDay }) => [date, start, end, !!allDay]),
    [
      ['2026-01-05', '22:00', '23:59', false],
      ['2026-01-06', '00:00', '23:59', true],
      ['2026-01-07', '00:00', '01:00', false],
    ],
  );
  const whole = byDay([{ ...raw, from: 0, to: 0, days: ['2026-01-06', '2026-01-07'] }], now());
  assert.deepEqual(
    whole.map(({ date, allDay }) => [date, allDay]),
    [
      ['2026-01-06', true],
      ['2026-01-07', true],
    ],
  );
  const late = byDay([{ ...raw, from: at(5, 23), to: at(6, 0) }], now());
  assert.deepEqual(
    late.map(({ date, end }) => [date, end]),
    [['2026-01-05', '23:59']],
  );
});

test('at most 300 events of the window are kept, the coming ones first', () => {
  const many = Array.from({ length: 500 }, (_, index) => ({
    ...raw,
    key: String(index),
    from: at(1 + (index % 8), 9),
    to: at(1 + (index % 8), 10),
  }));
  const found = byDay(many, now());
  assert.equal(found.length, 300);
  assert.equal(found.filter(({ date }) => date >= '2026-01-05').length, 248);
  assert.equal(byDay([{ ...raw, from: at(-20, 9), to: at(-20, 10) }], now()).length, 0);
});

/** An Apple Calendar in memory, answering the two scripts. */
function fakeApple() {
  const events = new Map<string, { title: string; start: string; end: string }>();
  const asked: boolean[] = [];
  let made = 0;
  let failing = false;
  const runner: ScriptRunner = async (script, args) => {
    const input = JSON.parse(args[0]!) as {
      ask: boolean;
      ops?: { key: string; op: string; eid?: string; title: string; start: string; end: string }[];
    };
    asked.push(input.ask);
    if (script === calendarScripts.read)
      return JSON.stringify({
        data: {
          events: [...events].map(([id, event]) => ({
            uid: 'u' + id,
            eid: id,
            title: event.title,
            start: Date.parse(event.start),
            end: Date.parse(event.end),
            calendar: 'Home',
          })),
        },
      });
    return JSON.stringify({
      data: {
        results: input.ops!.map((op) => {
          if (failing) return { key: op.key, failed: true };
          const { title, start, end } = op;
          if (op.op === 'add') {
            if (
              [...events.values()].some(
                (one) => one.title === title && one.start === start && one.end === end,
              )
            )
              return { key: op.key, foreign: true };
            const id = 'made' + ++made;
            events.set(id, { title, start, end });
            return { key: op.key, uid: 'u' + id, eid: id };
          }
          if (!events.has(op.eid!)) return { key: op.key, gone: true };
          if (op.op === 'remove') {
            events.delete(op.eid!);
            return { key: op.key, gone: true };
          }
          events.set(op.eid!, { title, start, end });
          return { key: op.key, uid: 'u' + op.eid, eid: op.eid };
        }),
      },
    });
  };
  return { events, asked, runner, fail: (value: boolean) => (failing = value) };
}

const own = (id: string, title: string, date = '2026-01-06') => ({
  id,
  title,
  date,
  start: '10:00',
  end: '11:00',
});

test('own events are written, changed and removed, and a foreign one is never touched', async (t) => {
  const apple = fakeApple();
  const foreign = {
    title: 'Dentist',
    start: new Date(2026, 0, 6, 10).toISOString(),
    end: new Date(2026, 0, 6, 11).toISOString(),
  };
  apple.events.set('theirs', { ...foreign });
  const sync = createCalendarSync({
    dir: await folder(t),
    runner: apple.runner,
    now,
    connected: () => true,
  });
  const titles = () => [...apple.events.values()].map(({ title }) => title).sort();
  const read = async (ids: string[]) =>
    (await sync.read({ service: 'apple-calendar', own: ids })) as { events: ReadEvent[] };

  const write = (events: object[]) =>
    sync.write({ switched: true, events: events.map((event) => ({ want: true, ...event })) });

  // The same as a foreign one, and one from the past: neither is made.
  await write([own('a', 'Plan'), own('b', 'Dentist'), own('old', 'Old', '2026-01-01')]);
  assert.deepEqual(titles(), ['Dentist', 'Plan']);
  assert.deepEqual(
    (await read(['a', 'b'])).events.map(({ title }) => title),
    ['Dentist'],
  );

  apple.fail(true);
  await assert.rejects(write([own('a', 'Plan B'), own('b', 'Dentist')]), /save/);
  apple.fail(false);
  await write([own('a', 'Plan B'), own('b', 'Dentist')]);
  assert.deepEqual(titles(), ['Dentist', 'Plan B']);

  await write([]);
  assert.deepEqual(apple.events.get('theirs'), foreign);
  assert.deepEqual(titles(), ['Dentist']);
});

test('without the switch only marked events go, and an unmarked copy is removed', async (t) => {
  const apple = fakeApple();
  const sync = createCalendarSync({
    dir: await folder(t),
    runner: apple.runner,
    now,
    connected: () => true,
  });
  const write = async (events: object[]) =>
    (await sync.write({ events })) as { copies: { id: string; was: string }[] };
  const marked = { ...own('a', 'Plan'), want: true, marked: true };
  const made = await write([marked, own('b', 'Plain')]);
  assert.deepEqual(made.copies, [{ id: 'a', was: '2026-01-06 10:00-11:00 Plan' }]);
  // Another device has the copy, or has the first go.
  await write([marked, { ...own('c', 'Theirs'), want: true, other: true }]);
  assert.equal(apple.events.size, 1);
  // No word leaves it, a no removes it, and so does removing the event.
  await write([own('a', 'Plan')]);
  assert.equal(apple.events.size, 1);
  await write([{ ...own('a', 'Plan'), want: false }]);
  assert.equal(apple.events.size, 0);
  await write([marked]);
  await write([]);
  assert.equal(apple.events.size, 0);
});

/** Google Calendar in memory. It asks before each act, as Google's server does. */
function fakeAccount() {
  const events = new Map<string, { summary: string; start: string; end: string }>();
  const acted: string[] = [];
  let made = 0;
  let failing = 0;
  const event = (id: string) => {
    const { summary, start, end } = events.get(id)!;
    return { id, summary, start: { dateTime: start }, end: { dateTime: end } };
  };
  const text = (value: object) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
  const client: McpConnection = {
    listTools: async () => ({ tools: [] }),
    async callTool({ name, arguments: args }) {
      if (failing) throw Object.assign(new Error('no'), { code: failing });
      if (name === 'list_events') return text({ events: [...events.keys()].map(event) });
      assert.equal(name, 'get_event');
      const id = String(args.eventId);
      return events.has(id)
        ? text(event(id))
        : { isError: true, content: [{ type: 'text', text: 'Event not found.' }] };
    },
    close: async () => {},
  };
  const source = { provider: 'google-calendar', url: 'https://calendarmcp.googleapis.com/mcp/v1' };
  const asking = createGoogleActs(() => async (_url, init) => {
    const { params } = JSON.parse(String(init!.body)) as {
      params: {
        name: string;
        arguments: Record<string, string>;
        inputResponses?: { q: { content: { ok: string } } };
      };
    };
    const reply = (result: object) =>
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), {
        headers: { 'content-type': 'application/json' },
      });
    if (failing) return new Response('no', { status: failing });
    const choice = params.inputResponses?.q.content.ok;
    if (!choice)
      return reply({
        resultType: 'input_required',
        requestState: 's',
        inputRequests: {
          q: {
            params: {
              message: `Google will **${params.name}**.`,
              requestedSchema: {
                properties: { ok: { type: 'string', enum: ['ALLOW', 'DENY_ONCE'] } },
              },
            },
          },
        },
      });
    if (choice === 'DENY_ONCE')
      return reply({ isError: true, content: [{ type: 'text', text: 'UserDeniedAction' }] });
    const { name, arguments: args } = params;
    assert.equal(args.notificationLevel, 'NONE');
    assert.ok(!('attendees' in args) && !('description' in args));
    acted.push(name);
    if (name === 'delete_event') events.delete(args.eventId!);
    const id = name === 'create_event' ? 'g' + ++made : args.eventId!;
    if (name !== 'delete_event')
      events.set(id, { summary: args.summary!, start: args.startTime!, end: args.endTime! });
    return reply(text({ id }));
  });
  async function computer(t: Parameters<typeof folder>[0]) {
    const sync = createCalendarSync({
      dir: await folder(t),
      now,
      connected: () => true,
      google: async () => ({ source, client }),
      acts: async () => ({
        start: (call) => asking.start(source, 'g', 'token', call),
        answer: (id, choice) => asking.answer(source, 'g', 'token', id, choice),
      }),
    });
    const write = async (body: object) =>
      (await sync.writeGoogle(body as Record<string, unknown>)) as {
        copies: { id: string; ref: string }[];
        asks: string[];
        asked: { id: string; question: { id: string; text: string } }[];
        declined: { id: string; made: boolean }[];
        removed: string[];
        changed: { id: string; title: string }[];
      };
    return { sync, write };
  }
  return { events, acted, computer, fail: (code: number) => (failing = code) };
}

const marked = (title: string) => ({ ...own('a', title), want: true, marked: true });

test('a question of Google waits for the person, and only their choice answers it', async (t) => {
  const google = fakeAccount();
  const mac = await google.computer(t);
  const first = await mac.write({ events: [marked('Plan')] });
  assert.equal(first.asked[0]!.question.text, 'Google will **create_event**.');
  assert.deepEqual(google.acted, []);
  // Not tried again by itself.
  const later = await mac.write({ events: [marked('Plan')] });
  assert.deepEqual([later.asked, later.asks], [[], ['a']]);
  const seen = await mac.write({ events: [marked('Plan')], review: 'a' });
  const done = await mac.write({
    events: [marked('Plan')],
    answer: { question: seen.asked[0]!.question.id, choice: 'ALLOW' },
  });
  assert.deepEqual(google.acted, ['create_event']);
  assert.deepEqual([done.asks, done.copies.map(({ ref }) => ref)], [[], ['g1']]);
  await assert.rejects(
    mac.write({ events: [], answer: { question: seen.asked[0]!.question.id, choice: 'ALLOW' } }),
    /no longer open/,
  );

  // A change and a removal ask too. A no leaves Google as it is.
  const changed = await mac.write({ events: [marked('Plan B')] });
  const refused = await mac.write({
    events: [marked('Plan B')],
    answer: { question: changed.asked[0]!.question.id, choice: 'DENY_ONCE' },
  });
  assert.deepEqual(refused.declined, [{ id: 'a', made: true }]);
  assert.deepEqual(
    [...google.events.values()].map(({ summary }) => summary),
    ['Plan'],
  );
});

test('a copy the person changed in Google stays until they choose', async (t) => {
  const google = fakeAccount();
  const mac = await google.computer(t);
  const allow = async (title: string, more: object = {}) => {
    const asked = await mac.write({ events: [marked(title)], ...more });
    for (const { question } of asked.asked)
      await mac.write({
        events: [marked(title)],
        answer: { question: question.id, choice: 'ALLOW' },
      });
    return asked;
  };
  await allow('Plan');
  google.events.get('g1')!.summary = 'Moved by me';
  const found = await allow('Plan B');
  assert.deepEqual([found.asked, found.changed.map(({ title }) => title)], [[], ['Moved by me']]);
  // Use that: the event takes their words, and nothing is written.
  const used = await mac.write({ events: [marked('Moved by me')] });
  assert.deepEqual([used.asked, used.changed], [[], []]);
  google.events.get('g1')!.summary = 'Again';
  await allow('Mine');
  await allow('Mine', { keep: ['a'] });
  assert.equal(google.events.get('g1')!.summary, 'Mine');
  // Removed there: the mark comes off and nothing is made again.
  google.events.clear();
  assert.deepEqual((await mac.write({ events: [marked('Mine 2')] })).removed, ['a']);
});

test('unmarking and removing take away only what Maxelle made', async (t) => {
  const google = fakeAccount();
  const mac = await google.computer(t);
  google.events.set('theirs', {
    summary: 'Dentist',
    start: '2026-01-06T10:00:00',
    end: '2026-01-06T11:00:00',
  });
  const first = await mac.write({
    events: [marked('Dentist'), { ...own('b', 'Plan'), want: true }],
  });
  assert.deepEqual(
    first.asked.map(({ id }) => id),
    ['b'],
  );
  await mac.write({
    events: [marked('Dentist'), { ...own('b', 'Plan'), want: true }],
    answer: { question: first.asked[0]!.question.id, choice: 'ALLOW' },
  });
  const gone = await mac.write({ events: [] });
  await mac.write({
    events: [],
    answer: { question: gone.asked[0]!.question.id, choice: 'ALLOW' },
  });
  assert.deepEqual([...google.events.keys()], ['theirs']);
});

test('two computers end with one copy, and errors of Google are kept for later', async (t) => {
  const google = fakeAccount();
  const mac = await google.computer(t);
  const pc = await google.computer(t);
  google.fail(401);
  await assert.rejects(mac.write({ events: [marked('Plan')] }), /sign-in/);
  google.fail(429);
  await assert.rejects(mac.write({ events: [marked('Plan')] }), /wait a while/);
  google.fail(0);
  const asked = await mac.write({ events: [marked('Plan')] });
  await mac.write({
    events: [marked('Plan')],
    answer: { question: asked.asked[0]!.question.id, choice: 'ALLOW' },
  });
  // Before the note of the first computer arrives, and after.
  const second = await pc.write({ events: [marked('Plan')] });
  assert.deepEqual([second.asked, second.copies], [[], []]);
  await pc.write({ events: [{ ...marked('Plan'), other: true }] });
  await pc.write({ events: [] });
  assert.equal(google.events.size, 1);
});

test('only the switch asks macOS, and an unanswered question stays quiet', async (t) => {
  const inputs: boolean[] = [];
  const sync = createCalendarSync({
    dir: await folder(t),
    runner: async (_script, args) => {
      inputs.push((JSON.parse(args[0]!) as { ask: boolean }).ask);
      return JSON.stringify({ unasked: true });
    },
    now,
    connected: () => true,
  });
  await assert.rejects(sync.read({ service: 'apple-calendar' }), /has not asked/);
  await assert.rejects(sync.read({ service: 'apple-calendar', ask: true }), /has not asked/);
  assert.deepEqual(inputs, [false, true]);
});

function fakeGoogle(pages: object[], failure?: Error) {
  const calls: Record<string, unknown>[] = [];
  const client: McpConnection = {
    listTools: async () => ({ tools: [] }),
    async callTool(params) {
      if (failure) throw failure;
      assert.equal(params.name, 'list_events');
      calls.push(params.arguments);
      return { content: [{ type: 'text', text: JSON.stringify(pages[calls.length - 1]) }] };
    },
    close: async () => {},
  };
  const source = { provider: 'google-calendar', url: 'https://calendarmcp.googleapis.com/mcp/v1' };
  return { calls, google: async () => ({ source, client }) };
}

test('Google events are read page by page, without notes and guests', async (t) => {
  const timed = (id: string, more: object = {}) => ({
    id,
    summary: 'Call ' + id,
    start: { dateTime: new Date(2026, 0, 6, 9).toISOString() },
    end: { dateTime: new Date(2026, 0, 6, 10).toISOString() },
    ...more,
  });
  const fake = fakeGoogle([
    {
      summary: 'sam@example.com',
      events: [
        timed('1', {
          description: 'Join https://meet.google.com/abc-defg-hij now, private words',
          attendees: [{ email: 'a@example.com' }],
        }),
        timed('2', { status: 'cancelled' }),
        timed('3', { attendees: [{ self: true, responseStatus: 'declined' }] }),
      ],
      nextPageToken: 'next',
    },
    {
      summary: 'sam@example.com',
      events: [{ id: '4', start: { date: '2026-01-07' }, end: { date: '2026-01-08' } }],
    },
  ]);
  const sync = createCalendarSync({
    dir: await folder(t),
    now,
    google: fake.google,
    connected: () => true,
  });
  const { events } = (await sync.read({ service: 'google-calendar' })) as { events: ReadEvent[] };
  assert.deepEqual(
    events.map(({ title, date, allDay, link, calendar }) => [
      title,
      date,
      !!allDay,
      link,
      calendar,
    ]),
    [
      ['Call 1', '2026-01-06', false, 'https://meet.google.com/abc-defg-hij', 'Google Calendar'],
      ['No title', '2026-01-07', true, undefined, 'Google Calendar'],
    ],
  );
  assert.ok(!JSON.stringify(events).includes('private words'));
  assert.ok(!JSON.stringify(events).includes('a@example.com'));
  assert.equal(fake.calls[1]!.pageToken, 'next');
});

test('a sign-in Google no longer takes and a full quota end in plain words', async (t) => {
  const dir = await folder(t);
  for (const [code, words] of [
    [401, /Google did not accept the sign-in/],
    [429, /wait a while/],
  ] as const) {
    const fake = fakeGoogle([], Object.assign(new Error('secret words of the server'), { code }));
    const sync = createCalendarSync({ dir, now, google: fake.google, connected: () => true });
    await assert.rejects(sync.read({ service: 'google-calendar' }), (error: Error) => {
      assert.match(error.message, words);
      assert.ok(!error.message.includes('secret'));
      return true;
    });
  }
  const off = createCalendarSync({ dir, now, connected: () => false });
  await assert.rejects(off.read({ service: 'google-calendar' }), /not connected/);
  await assert.rejects(off.write({ events: [] }), /not connected/);
});

test(
  'the calendar scripts compile',
  { skip: process.platform !== 'darwin' && 'osacompile is on a Mac' },
  async (t) => {
    const dir = await folder(t);
    for (const [name, script] of Object.entries(calendarScripts)) {
      await writeFile(join(dir, name + '.js'), script);
      await promisify(execFile)('/usr/bin/osacompile', [
        '-l',
        'JavaScript',
        '-o',
        join(dir, name + '.scpt'),
        join(dir, name + '.js'),
      ]);
    }
  },
);
