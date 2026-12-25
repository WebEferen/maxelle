import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { calendarScripts, type ScriptRunner } from './apple.js';
import { byDay, createCalendarSync, type ReadEvent } from './calendar.js';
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

  // The same as a foreign one, and one from the past: neither is made.
  await sync.write({
    events: [own('a', 'Plan'), own('b', 'Dentist'), own('old', 'Old', '2026-01-01')],
  });
  assert.deepEqual(titles(), ['Dentist', 'Plan']);
  assert.deepEqual(
    (await read(['a', 'b'])).events.map(({ title }) => title),
    ['Dentist'],
  );

  apple.fail(true);
  await assert.rejects(sync.write({ events: [own('a', 'Plan B'), own('b', 'Dentist')] }), /save/);
  apple.fail(false);
  await sync.write({ events: [own('a', 'Plan B'), own('b', 'Dentist')] });
  assert.deepEqual(titles(), ['Dentist', 'Plan B']);

  await sync.write({ events: [] });
  assert.deepEqual(apple.events.get('theirs'), foreign);
  assert.deepEqual(titles(), ['Dentist']);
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
