import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { openAppleApp, type ScriptRunner } from './apple.js';
import { isObject, type AppleApp, type JsonObject } from './contracts.js';
import { ApiError } from './errors.js';

const platform = process.platform;
function setPlatform(value: string): void {
  Object.defineProperty(process, 'platform', { value });
}
beforeEach(() => setPlatform('darwin'));
afterEach(() => setPlatform(platform));

const calls: { app: AppleApp; name: string; args: JsonObject }[] = [
  { app: 'calendar', name: 'list_calendars', args: {} },
  { app: 'calendar', name: 'list_events', args: { from: '2026-03-01', to: '2026-03-02' } },
  {
    app: 'calendar',
    name: 'add_event',
    args: { title: 'a', start: '2026-01-05T10:00:00', end: '2026-01-05T11:00:00' },
  },
  { app: 'reminders', name: 'list_lists', args: {} },
  { app: 'reminders', name: 'list_reminders', args: {} },
  { app: 'notes', name: 'search_notes', args: { query: 'a' } },
  { app: 'notes', name: 'read_note', args: { id: 'x-coredata://1' } },
  { app: 'mail', name: 'list_mailboxes', args: {} },
  { app: 'mail', name: 'search_mail', args: {} },
  { app: 'mail', name: 'read_mail', args: { id: '7' } },
  { app: 'mail', name: 'write_mail', args: { body: 'Hi' } },
  { app: 'contacts', name: 'search_contacts', args: { query: 'a' } },
];

async function call(app: AppleApp, name: string, args: JsonObject, runner: ScriptRunner) {
  const result = await openAppleApp(app, runner).callTool({ name, arguments: args }, undefined, {
    signal: AbortSignal.timeout(5000),
    timeout: 5000,
  });
  assert.ok(isObject(result) && Array.isArray(result.content));
  const [first] = result.content as unknown[];
  assert.ok(isObject(first) && typeof first.text === 'string');
  return { isError: result.isError === true, text: first.text };
}

async function capture(app: AppleApp, name: string, args: JsonObject) {
  let seen: { script: string; input: JsonObject } | undefined;
  const result = await call(app, name, args, async (script, argv) => {
    assert.equal(argv.length, 1);
    seen = { script, input: JSON.parse(argv[0] ?? '') as JsonObject };
    return '{"data":[]}';
  });
  return { ...result, seen };
}

test('every tool is listed, and only the two that change something are not read-only', async () => {
  for (const app of ['mail', 'calendar', 'reminders', 'notes', 'contacts'] as const) {
    const listed = await openAppleApp(app).listTools(
      {},
      {
        signal: AbortSignal.timeout(1000),
        timeout: 1000,
      },
    );
    assert.ok(isObject(listed) && Array.isArray(listed.tools));
    const tools = listed.tools as { name: string; annotations: JsonObject }[];
    assert.deepEqual(
      tools.map((t) => t.name),
      calls.filter((c) => c.app === app).map((c) => c.name),
    );
    assert.ok(
      tools.every(
        (t) => t.annotations.readOnlyHint === !['add_event', 'write_mail'].includes(t.name),
      ),
    );
  }
});

test('hostile input travels only in argv', async () => {
  const hostile = '"); doShellScript("x';
  for (const [app, name, key] of [
    ['notes', 'search_notes', 'query'],
    ['notes', 'read_note', 'id'],
    ['mail', 'search_mail', 'from'],
    ['contacts', 'search_contacts', 'query'],
    ['reminders', 'list_reminders', 'list'],
  ] as const) {
    const clean = await capture(app, name, { [key]: 'plain' });
    const dirty = await capture(app, name, { [key]: hostile });
    assert.equal(dirty.seen?.script, clean.seen?.script);
    assert.equal(dirty.seen?.input[key], hostile);
  }
});

test('arguments are validated and clamped', async () => {
  const high = await capture('notes', 'search_notes', { query: 'q'.repeat(999), limit: 1000 });
  assert.equal(high.seen?.input.limit, 50);
  assert.equal(String(high.seen?.input.query).length, 200);
  const low = await capture('notes', 'search_notes', { query: 'q', limit: -3 });
  assert.equal(low.seen?.input.limit, 1);
  const quarter = await capture('calendar', 'list_events', {
    from: '2026-01-01',
    to: '2026-04-02',
  });
  assert.equal(quarter.seen?.input.from, new Date(2026, 0, 1).toISOString());
  assert.equal(quarter.seen?.input.to, new Date(2026, 3, 3).toISOString());
  for (const [app, name, args] of [
    ['calendar', 'list_events', { from: '2026-01-01', to: '2026-04-03' }],
    ['calendar', 'list_events', { from: '2026-02-31', to: '2026-03-03' }],
    ['calendar', 'list_events', { from: '2026-03-03', to: '2026-03-01' }],
    ['calendar', 'list_events', { from: 'tomorrow', to: '2026-03-01' }],
    ['notes', 'search_notes', { query: '  ' }],
    ['notes', 'search_notes', { query: 5 }],
    ['mail', 'search_mail', { unread: 'yes' }],
    ['mail', 'read_mail', { id: '1 or 2' }],
    ['mail', 'send_mail', {}],
  ] as const) {
    const result = await capture(app, name, { ...args });
    assert.ok(result.isError, `${name} ${JSON.stringify(args)}`);
    assert.equal(result.seen, undefined);
  }
});

test('refusals and failures become plain errors', async () => {
  const refused = await call('calendar', 'list_calendars', {}, async () => '{"refused":true}');
  assert.deepEqual(refused, {
    isError: true,
    text: 'Allow Maxelle to read your calendars in System Settings, Privacy & Security, Calendars.',
  });
  const fails = (detail: JsonObject) =>
    call('mail', 'list_mailboxes', {}, async () => {
      throw Object.assign(new Error('secret'), detail);
    });
  assert.match(
    (await fails({ stderr: 'execution error: Not authorized (-1743)' })).text,
    /Automation/,
  );
  assert.equal((await fails({ killed: true })).text, 'Mail took too long to answer.');
  assert.match((await fails({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })).text, /too large/);
  assert.equal((await fails({ stderr: 'private detail' })).text, 'Could not read Mail.');
});

test('other systems are told it needs a Mac', () => {
  setPlatform('linux');
  assert.throws(
    () => openAppleApp('notes'),
    (error) => error instanceof ApiError && error.message === 'This works on a Mac.',
  );
});

test('note search skips locked notes, sorts newest first and cuts an excerpt', async () => {
  const { seen } = await capture('notes', 'search_notes', { query: 'Milk', limit: 1 });
  assert.ok(seen);
  let filter: unknown;
  const found = {
    id: () => ['old', 'new'],
    name: () => ['Old', 'New'],
    modificationDate: () => [new Date(1000), new Date(2000)],
  };
  const note = {
    plaintext: () => `${'x'.repeat(100)}\nbuy milk\n${'y'.repeat(500)}`,
    container: () => ({ name: () => 'Home' }),
  };
  const notes = {
    whose: (value: unknown) => {
      filter = value;
      return found;
    },
    byId: () => note,
  };
  const output = runInNewContext(`${seen.script}\nrun([argument])`, {
    Application: () => ({ notes }),
    argument: JSON.stringify(seen.input),
  }) as string;
  const { data } = JSON.parse(output) as { data: JsonObject[] };
  assert.equal(data.length, 1);
  assert.equal(data[0]?.id, 'new');
  assert.match(String(data[0]?.excerpt), /buy milk/);
  assert.ok(String(data[0]?.excerpt).length <= 200);
  assert.match(JSON.stringify(filter), /"passwordProtected":false/);
});

test('every script compiles', { skip: platform !== 'darwin' }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'maxelle-apple-'));
  try {
    for (const { app, name, args } of calls) {
      const { seen } = await capture(app, name, args);
      assert.ok(seen, name);
      const compiled = spawnSync(
        '/usr/bin/osacompile',
        ['-l', 'JavaScript', '-o', join(directory, `${name}.scpt`), '-e', seen.script],
        { encoding: 'utf8' },
      );
      assert.equal(compiled.status, 0, `${name}: ${compiled.stderr}`);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
