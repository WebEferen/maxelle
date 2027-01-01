import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import {
  addMessage,
  addProject,
  addProjectRoom,
  listedRooms,
  createRoom,
  createWorkspace,
  parseWorkspace,
  addAgent,
  addEvent,
  addTask,
  askComputer,
  recordPlace,
  removePlace,
  removeTask,
  setPlaceOf,
  updateTask,
  askMind,
  latestMind,
  mindOf,
  mindSnapshot,
  shareMind,
  claimAsks,
  claimedAsks,
  endAsk,
  enableAutomation,
  removeAutomation,
  saveAutomation,
  type Workspace,
} from '@maxelle/core';
import { freshState, synchronize, type SyncRequest } from './engine.js';
import { mergeRecord } from './records.js';
import { sendParcel, takeParcel } from './parcel.js';
import { pairCode, pairText } from './pair.js';
import { createCode, openKeys, type Keys } from './seal.js';
import {
  dispatchAlerts,
  handParcel,
  limits,
  planAlerts,
  removeAccount,
  saveDevice,
  sendNotice,
  type Push,
  type QuietPush,
  type SendPushes,
  synchronizeAccount,
  type Sql,
} from './service.js';
import { schema } from './testing.js';

async function service() {
  const db = new PGlite();
  await db.exec(schema);
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  return { db, sql };
}

class Device {
  state = freshState();
  requests: SyncRequest[] = [];
  workspace: Workspace;
  private readonly sql: Sql;
  private readonly keys: Keys;
  private readonly user: string;
  constructor(sql: Sql, keys: Keys, workspace = createWorkspace(), user = 'user_1') {
    this.sql = sql;
    this.keys = keys;
    this.workspace = workspace;
    this.user = user;
  }
  async sync() {
    const result = await synchronize(this.workspace, this.state, this.keys, (request) => {
      this.requests.push(request);
      return synchronizeAccount(this.sql, this.user, JSON.parse(JSON.stringify(request)));
    });
    this.workspace = result.workspace;
    this.state = result.state;
    parseWorkspace(JSON.parse(JSON.stringify(this.workspace)));
  }
}
const people = (w: Workspace) => ({ ...w, settings: 0, deliveredReminders: 0 });

test('a code survives being typed by hand and a mistake is caught', async () => {
  const code = await createCode();
  assert.match(code, /^([0-9A-HJKMNP-TV-Z]{5}-){6}[0-9A-HJKMNP-TV-Z]{3}$/);
  const keys = await openKeys(code);
  assert.equal((await openKeys(code.toLowerCase().replaceAll('-', ' '))).proof, keys.proof);
  assert.notEqual((await openKeys(await createCode())).proof, keys.proof);
  await assert.rejects(openKeys(code.slice(0, -2)), /Check the sync code/);
  const sealed = await keys.seal('a', { x: 1 });
  assert.deepEqual(await keys.open('a', sealed), { x: 1 });
  await assert.rejects(keys.open('b', sealed));
});

test('a change beats no change, an edit beats a deletion and fields combine', () => {
  const base = { id: 'x', title: 'A', done: false };
  assert.deepEqual(mergeRecord(base, { ...base, title: 'B' }, { ...base, done: true }), {
    id: 'x',
    title: 'B',
    done: true,
  });
  assert.deepEqual(mergeRecord(base, undefined, { ...base, done: true }), { ...base, done: true });
  assert.equal(mergeRecord(base, undefined, base), undefined);
  assert.equal(mergeRecord(base, base, undefined), undefined);
  const event = { id: 'e', title: 'Call', start: '09:00', end: '10:00' };
  assert.deepEqual(
    mergeRecord(
      event,
      { ...event, title: 'Bank', start: '09:30' },
      { ...event, start: '08:00', end: '09:00' },
    ),
    { id: 'e', title: 'Bank', start: '08:00', end: '09:00' },
  );
  assert.equal(mergeRecord(base, { ...base, title: 'B' }, { ...base, title: 'C' })?.title, 'C');
});

test('two devices end up with the same workspace and the service sees none of it', async () => {
  const { db, sql } = await service();
  const keys = await openKeys(await createCode());
  let start = createWorkspace();
  start = createRoom(start, {
    id: 'secret-room',
    title: 'Salary talk',
    agentIds: [start.agents[0]!.id],
  });
  start = addMessage(start, 'secret-room', { id: 'm1', role: 'user', text: 'Pension numbers' });
  const laptop = new Device(sql, keys, start);
  await laptop.sync();
  const phone = new Device(sql, keys);
  await phone.sync();
  assert.deepEqual(people(phone.workspace), people(laptop.workspace));

  laptop.workspace = addMessage(laptop.workspace, 'secret-room', {
    id: 'm2',
    role: 'user',
    text: 'From laptop',
  });
  laptop.workspace = addTask(laptop.workspace, { id: 't1', title: 'Call the bank' });
  phone.workspace = addMessage(phone.workspace, 'secret-room', {
    id: 'm3',
    role: 'user',
    text: 'From phone',
  });
  phone.workspace = addEvent(phone.workspace, {
    id: 'e1',
    title: 'Dentist',
    date: '2027-01-08',
    start: '09:00',
    end: '10:00',
  });
  await Promise.all([laptop.sync(), phone.sync()]);
  await laptop.sync();
  await phone.sync();
  assert.deepEqual(people(phone.workspace), people(laptop.workspace));
  assert.equal(phone.workspace.rooms[0]!.messages.length, 3);

  laptop.workspace = { ...laptop.workspace, tasks: [] };
  await laptop.sync();
  await phone.sync();
  assert.equal(phone.workspace.tasks.length, 0);

  const quiet = laptop.requests.length;
  await laptop.sync();
  assert.equal(laptop.requests.length, quiet + 1);
  assert.deepEqual(laptop.requests.at(-1)!.push, []);

  const stored = JSON.stringify([
    (await db.query('select * from maxelle.records')).rows,
    (await db.query('select * from maxelle.accounts')).rows,
  ]);
  for (const word of ['secret-room', 'Salary', 'Pension', 'message:', 'Dentist'])
    assert.ok(!stored.includes(word), word);
});

test('an agent removed on one device returns when the other still talks to it', async () => {
  const { sql } = await service();
  const keys = await openKeys(await createCode());
  const laptop = new Device(sql, keys);
  laptop.workspace = addAgent(laptop.workspace, { id: 'nova', name: 'Nova' });
  await laptop.sync();
  const phone = new Device(sql, keys);
  await phone.sync();
  laptop.workspace = {
    ...laptop.workspace,
    agents: laptop.workspace.agents.filter((agent) => agent.id !== 'nova'),
  };
  phone.workspace = createRoom(phone.workspace, { id: 'r', agentIds: ['nova'] });
  await laptop.sync();
  await phone.sync();
  await laptop.sync();
  assert.equal(laptop.workspace.agents.find((agent) => agent.id === 'nova')?.name, 'Nova');
  assert.deepEqual(people(phone.workspace), people(laptop.workspace));
});

test('a long history arrives whole, across pages and batches', async () => {
  const { sql } = await service();
  const keys = await openKeys(await createCode());
  let long = createWorkspace();
  long = createRoom(long, { id: 'r', agentIds: [long.agents[0]!.id] });
  const at = Date.parse('2027-01-01T00:00:00.000Z');
  const messages = Array.from({ length: 1100 }, (_, i) => ({
    id: 'm' + i,
    role: 'user' as const,
    agentId: '',
    text: 'Note ' + i,
    createdAt: new Date(at + i * 1000).toISOString(),
  }));
  long = { ...long, rooms: long.rooms.map((room) => ({ ...room, messages })) };
  const laptop = new Device(sql, keys, long);
  await laptop.sync();
  const phone = new Device(sql, keys);
  await phone.sync();
  assert.deepEqual(phone.workspace.rooms[0]!.messages, messages);
});

test('accounts are apart, a wrong code is refused and leaving removes everything', async () => {
  const { db, sql } = await service();
  const keys = await openKeys(await createCode());
  const mine = new Device(sql, keys);
  mine.workspace = addTask(mine.workspace, { id: 't', title: 'Mine' });
  await mine.sync();
  const other = new Device(sql, keys, createWorkspace(), 'user_2');
  await other.sync();
  assert.equal(other.workspace.tasks.length, 0);
  await assert.rejects(new Device(sql, await openKeys(await createCode())).sync(), {
    status: 409,
  });
  const due = '2027-01-08T08:45:00.000Z';
  const alert = { id: 'a', due, sealed: await keys.seal('a', 'Dentist') };
  await planAlerts(sql, 'user_1', { proof: keys.proof, alerts: [alert] });
  await planAlerts(sql, 'user_1', { proof: keys.proof, alerts: [alert] });
  assert.equal((await db.query('select * from maxelle.alerts')).rows.length, 1);
  await removeAccount(sql, 'user_1');
  await assert.rejects(mine.sync(), { status: 410 });
  for (const table of ['records', 'alerts', 'accounts'])
    assert.equal(
      (await db.query(`select * from maxelle.${table} where user_id = 'user_1'`)).rows.length,
      0,
      table,
    );
});

test('a due reminder reaches the phones of its owner once, sealed', async () => {
  const { db, sql } = await service();
  const keys = await openKeys(await createCode());
  await new Device(sql, keys).sync();
  await new Device(sql, keys, createWorkspace(), 'user_2').sync();
  const { proof } = keys;
  const phone = (n: string) => `ExponentPushToken[${n}]`;
  await saveDevice(sql, 'user_1', { proof, id: 'a', token: phone('one') });
  await saveDevice(sql, 'user_1', { proof, id: 'b', token: phone('gone') });
  await saveDevice(sql, 'user_2', { proof, id: 'a', token: phone('other') });
  await assert.rejects(async () => saveDevice(sql, 'user_1', { proof, id: 'c', token: 'x' }), {
    status: 400,
  });
  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const alert = async (id: string, minutes: number) => ({
    id,
    due: at(minutes),
    sealed: await keys.seal(id, { title: 'Dentist' }),
  });
  await planAlerts(sql, 'user_1', {
    proof,
    alerts: [await alert('due', -1), await alert('later', 60), await alert('stale', -600)],
  });
  await assert.rejects(dispatchAlerts(sql, () => Promise.reject(new Error('offline'))));
  const sent: Push[] = [];
  const send: SendPushes = (messages) => {
    sent.push(...(messages as Push[]));
    return Promise.resolve([phone('gone')]);
  };
  await dispatchAlerts(sql, send);
  await dispatchAlerts(sql, send);
  assert.deepEqual(sent.map(({ to }) => to).sort(), [phone('gone'), phone('one')]);
  assert.ok(!JSON.stringify(sent).includes('Dentist'));
  assert.deepEqual(await keys.open('due', sent[0]!.data.sealed), { title: 'Dentist' });
  assert.deepEqual(
    (await db.query<{ id: string }>('select id from maxelle.alerts')).rows.map(({ id }) => id),
    ['later'],
  );
  assert.equal((await db.query('select 1 from maxelle.devices')).rows.length, 2);
});

test('a device that planned an alert itself gets no push for it', async () => {
  const { sql } = await service();
  const keys = await openKeys(await createCode());
  await new Device(sql, keys, createWorkspace(), 'user_1').sync();
  const { proof } = keys;
  const phone = (n: string) => `ExponentPushToken[${n}]`;
  await saveDevice(sql, 'user_1', { proof, id: 'a', token: phone('holds'), have: ['one'] });
  await saveDevice(sql, 'user_1', { proof, id: 'b', token: phone('not') });
  await assert.rejects(
    async () => saveDevice(sql, 'user_1', { proof, id: 'c', token: phone('bad'), have: [1] }),
    { status: 400 },
  );
  const due = new Date(Date.now() - 60_000).toISOString();
  await planAlerts(sql, 'user_1', {
    proof,
    alerts: ['one', 'two'].map((id) => ({ id, due, sealed: 'x' })),
  });
  const sent: Push[] = [];
  await dispatchAlerts(sql, async (messages) => (sent.push(...(messages as Push[])), []));
  assert.deepEqual(sent.map(({ to, data }) => `${data.id} ${to}`).sort(), [
    `one ${phone('not')}`,
    `two ${phone('holds')}`,
    `two ${phone('not')}`,
  ]);
});

test('a notification goes at once to the phones that asked, once, and not too often', async () => {
  const { sql } = await service();
  const keys = await openKeys(await createCode());
  await new Device(sql, keys, createWorkspace(), 'user_1').sync();
  const { proof } = keys;
  const phone = (n: string) => `ExponentPushToken[${n}]`;
  await saveDevice(sql, 'user_1', { proof, id: 'a', token: phone('wants'), want: ['waiting'] });
  await saveDevice(sql, 'user_1', {
    proof,
    id: 'b',
    token: phone('only-answers'),
    want: ['answer'],
    reminders: false,
  });
  await saveDevice(sql, 'user_1', {
    proof,
    id: 'q',
    token: phone('quiet'),
    quiet: true,
    reminders: false,
  });
  const sent: Push[] = [];
  const silent: QuietPush[] = [];
  const send: SendPushes = async (messages) => {
    for (const message of messages)
      if ('title' in message) sent.push(message);
      else silent.push(message);
    return [];
  };
  const notice = (id: string, topic = 'waiting') => ({ proof, id, topic, sealed: 'x' });
  assert.deepEqual(await sendNotice(sql, 'user_1', notice('one'), send), { sent: 1 });
  assert.deepEqual(await sendNotice(sql, 'user_1', notice('one'), send), { sent: 0 });
  assert.deepEqual(
    sent.map(({ to, body, data }) => [to, body, data]),
    [
      [
        phone('wants'),
        'Open Maxelle to see what is new.',
        { id: 'one', sealed: 'x', notice: true },
      ],
    ],
  );
  // A phone that did not ask to be rung only wakes, and learns nothing from the push itself.
  assert.deepEqual(silent, [
    { to: phone('quiet'), priority: 'normal', _contentAvailable: true, data: { quiet: true } },
  ]);
  await assert.rejects(async () => sendNotice(sql, 'user_1', notice('two', 'no way'), send), {
    status: 400,
  });
  await assert.rejects(sendNotice(sql, 'user_2', notice('two'), send), { status: 410 });
  for (let n = 1; n < limits.notices; n++) await sendNotice(sql, 'user_1', notice('n' + n), send);
  await assert.rejects(sendNotice(sql, 'user_1', notice('over'), send), { status: 429 });

  // A phone that turned reminders off gets no reminder.
  await planAlerts(sql, 'user_1', {
    proof,
    alerts: [{ id: 'due', due: new Date(Date.now() - 60_000).toISOString(), sealed: 'x' }],
  });
  sent.length = 0;
  await dispatchAlerts(sql, send);
  assert.deepEqual(
    sent.map(({ to }) => to),
    [phone('wants')],
  );
});

test('a malformed request changes nothing', async () => {
  const { db, sql } = await service();
  const proof = 'p';
  for (const body of [
    null,
    { proof, cursor: -1, push: [] },
    { proof, cursor: 0, push: [{ id: 'a b', base: 0, sealed: 'x' }] },
    { proof, cursor: 0, push: [{ id: 'a', base: 0, sealed: '<x>' }] },
    { proof, cursor: 0, push: Array(201).fill({ id: 'a', base: 0, sealed: null }) },
    { proof, cursor: 0, push: Array(2).fill({ id: 'a', base: 0, sealed: null }) },
  ])
    await assert.rejects(async () => synchronizeAccount(sql, 'user_1', body), { status: 400 });
  assert.equal((await db.query('select * from maxelle.accounts')).rows.length, 0);
});

test('a scanned code is the one that was shown, and other QR codes are ignored', async () => {
  const code = await createCode();
  assert.equal(pairCode(pairText(code)), code);
  assert.equal(pairCode('https://example.com/' + code), undefined);
});

test('API keys follow the person, and a device that cannot use one leaves it alone', async () => {
  const { sql } = await service();
  const keys = await openKeys(await createCode());
  const device = (names: string[], values: Record<string, string> = {}) => {
    let state = freshState();
    let workspace = createWorkspace();
    const self = {
      values,
      state: () => state,
      async sync(on = true) {
        const result = await synchronize(
          workspace,
          state,
          keys,
          (body) => synchronizeAccount(sql, 'user_1', JSON.parse(JSON.stringify(body))),
          on ? { names, values: self.values } : undefined,
        );
        ({ state, workspace } = result);
        if (on) self.values = result.vault;
      },
    };
    return self;
  };
  const phone = device(['openai', 'anthropic'], { openai: 'one', anthropic: 'two' });
  const laptop = device(['openai']);
  const tablet = device(['openai', 'anthropic']);
  await phone.sync();
  await laptop.sync();
  assert.deepEqual(laptop.values, { openai: 'one' });
  await laptop.sync();
  await tablet.sync();
  assert.deepEqual(tablet.values, { openai: 'one', anthropic: 'two' });
  assert.ok(!JSON.stringify(tablet.state()).includes('"two"'));

  // Turning it off on one device removes nothing anywhere.
  await laptop.sync(false);
  await phone.sync();
  assert.deepEqual(phone.values, { openai: 'one', anthropic: 'two' });

  await laptop.sync();

  // A removed key goes everywhere, unless another device replaced it in the meantime.
  phone.values = {};
  tablet.values = { openai: 'one', anthropic: 'three' };
  await phone.sync();
  await tablet.sync();
  assert.deepEqual(tablet.values, { anthropic: 'three' });
  await laptop.sync();
  assert.deepEqual(laptop.values, {});
  await phone.sync();
  assert.deepEqual(phone.values, { anthropic: 'three' });
});

test('starting to sync API keys does not bring back an erased copy', async () => {
  const { db, sql } = await service();
  const keys = await openKeys(await createCode());
  const laptop = new Device(sql, keys);
  await laptop.sync();
  await removeAccount(sql, 'user_1');
  await assert.rejects(
    synchronize(
      laptop.workspace,
      laptop.state,
      keys,
      (body) => synchronizeAccount(sql, 'user_1', body),
      { names: ['openai'], values: { openai: 'one' } },
    ),
    { status: 410 },
  );
  assert.equal((await db.query('select 1 from maxelle.accounts')).rows.length, 0);
});

test('a device that joins again keeps what another one deleted meanwhile', async () => {
  const { sql } = await service();
  const keys = await openKeys(await createCode());
  const laptop = new Device(sql, keys, addTask(createWorkspace(), { id: 't', title: 'Rent' }));
  await laptop.sync();
  const phone = new Device(sql, keys);
  await phone.sync();
  phone.workspace = { ...phone.workspace, tasks: [] };
  await phone.sync();
  laptop.state = freshState();
  await laptop.sync();
  await phone.sync();
  assert.equal(laptop.workspace.tasks[0]?.title, 'Rent');
  assert.equal(phone.workspace.tasks[0]?.title, 'Rent');
});

const news = {
  id: 'news',
  title: 'News',
  agentId: 'maxelle',
  instruction: 'Read the news',
  days: [1, 2],
  time: '08:00',
};

test('automations travel, combine edits and are deleted everywhere', async () => {
  const { sql } = await service();
  const keys = await openKeys(await createCode());
  const phone = new Device(sql, keys, saveAutomation(createWorkspace(), news));
  const computer = new Device(sql, keys);
  await phone.sync();
  await computer.sync();
  assert.equal(computer.workspace.automations?.[0]?.instruction, 'Read the news');
  phone.workspace = saveAutomation(phone.workspace, { ...news, time: '09:30' });
  computer.workspace = enableAutomation(computer.workspace, 'news', false);
  for (const device of [phone, computer, phone]) await device.sync();
  assert.deepEqual(phone.workspace.automations, computer.workspace.automations);
  assert.equal(phone.workspace.automations?.[0]?.time, '09:30');
  assert.equal(phone.workspace.automations?.[0]?.enabled, false);
  phone.workspace = removeAutomation(phone.workspace, 'news');
  await phone.sync();
  await computer.sync();
  assert.deepEqual(computer.workspace.automations, []);
});

test('a project travels with its conversations, and both devices can add one', async () => {
  const { sql } = await service();
  const keys = await openKeys(await createCode());
  const room = (state: Workspace, id: string) =>
    addProjectRoom(createRoom(state, { id, title: id, agentIds: ['maxelle'] }), 'p1', id);
  const start = addProject(createWorkspace(), { id: 'p1', name: 'garden', repo: 'mira/garden' });
  const one = new Device(sql, keys, room(start, 'first'));
  const two = new Device(sql, keys);
  await one.sync();
  await two.sync();
  one.workspace = room(one.workspace, 'second');
  two.workspace = room(two.workspace, 'third');
  for (const device of [one, two, one]) await device.sync();
  for (const { workspace } of [one, two]) {
    assert.deepEqual([...workspace.projects![0]!.roomIds].sort(), ['first', 'second', 'third']);
    const listed = listedRooms(workspace).map(({ id }) => id);
    assert.ok(!listed.some((id) => ['first', 'second', 'third'].includes(id)));
  }
});

test('two computers want the same question from the phone and only one answers it', async () => {
  const { sql } = await service();
  const keys = await openKeys(await createCode());
  const start = createWorkspace();
  const agentIds = [start.agents[0]!.id];
  let asked = createRoom(start, { id: 'r', title: 'Trip', agentIds });
  asked = addMessage(asked, 'r', { id: 'm', role: 'user', text: 'Plan it.' });
  const phone = new Device(sql, keys, askComputer(asked, 'r', agentIds));
  const laptop = new Device(sql, keys);
  const mini = new Device(sql, keys);
  for (const device of [phone, laptop, mini]) await device.sync();
  laptop.workspace = claimAsks(laptop.workspace, { id: 'laptop', name: 'Laptop' });
  mini.workspace = claimAsks(mini.workspace, { id: 'mini', name: 'Mini' });
  await laptop.sync();
  await mini.sync();
  assert.equal(claimedAsks(laptop.workspace, 'laptop').length, 1);
  assert.equal(claimedAsks(mini.workspace, 'mini').length, 0);
  laptop.workspace = endAsk(
    addMessage(laptop.workspace, 'r', { role: 'assistant', agentId: agentIds[0]!, text: 'Done.' }),
    'm',
  );
  for (const device of [laptop, phone, mini]) await device.sync();
  assert.equal(phone.workspace.rooms[0]!.messages.length, 2);
  assert.equal(phone.workspace.rooms[0]!.messages[0]!.ask, undefined);
  assert.deepEqual(people(phone.workspace).rooms, people(mini.workspace).rooms);
});

test('a device that skipped a kind of record reads it after an update', async () => {
  const { sql } = await service();
  const keys = await openKeys(await createCode());
  const phone = new Device(sql, keys, saveAutomation(createWorkspace(), news));
  const old = new Device(sql, keys);
  await phone.sync();
  await old.sync();
  // As an older version left it: the place in the history moved on, the record is not here.
  delete old.state.format;
  for (const [id, { key }] of Object.entries(old.state.known))
    if (key.startsWith('automation:')) delete old.state.known[id];
  old.workspace = { ...old.workspace };
  delete old.workspace.automations;
  await old.sync();
  await phone.sync();
  for (const { workspace } of [old, phone]) assert.equal(workspace.automations?.length, 1);
});

test('records of a newer version are left alone', async () => {
  const { sql } = await service();
  const keys = await openKeys(await createCode());
  const here = new Device(sql, keys);
  await here.sync();
  const id = await keys.name('dream:1');
  const sealed = await keys.seal(id, { key: 'dream:1', value: { id: '1' } });
  await synchronizeAccount(sql, 'user_1', {
    proof: keys.proof,
    cursor: here.state.cursor,
    push: [{ id, base: 0, sealed }],
  });
  await here.sync();
  here.workspace = addTask(here.workspace, { title: 'Still works' });
  await here.sync();
  const all = await synchronizeAccount(sql, 'user_1', { proof: keys.proof, cursor: 0, push: [] });
  assert.equal(all.changes.find((change) => change.id === id)?.sealed, sealed);
});

test('a phone sees what the computer knows, and its wish reaches the computer', async () => {
  const { db, sql } = await service();
  const keys = await openKeys(await createCode());
  const start = addMessage(
    createRoom(createWorkspace(), { id: 'r', title: 'Trip', agentIds: ['mira'] }),
    'r',
    { role: 'assistant', agentId: 'mira', text: 'Done.' },
  );
  const mac = new Device(
    sql,
    keys,
    shareMind(start, mindSnapshot(mindOf(start), { id: 'mac', name: 'MacBook' })),
  );
  const phone = new Device(sql, keys);
  await mac.sync();
  await phone.sync();
  const seen = latestMind(phone.workspace)!;
  assert.deepEqual(seen, latestMind(mac.workspace));
  assert.ok(seen.nodes.some(({ id }) => id === 'agent:mira'));
  phone.workspace = askMind(phone.workspace, 'mac', { kind: 'forget', node: seen.nodes[0]!.id });
  await phone.sync();
  await mac.sync();
  assert.equal(mac.workspace.mindAsks?.[0]?.request.node, seen.nodes[0]!.id);
  mac.workspace = { ...mac.workspace, mindAsks: [] };
  await mac.sync();
  await phone.sync();
  assert.deepEqual(phone.workspace.mindAsks, []);
  await db.close();
});

test('a file travels sealed in parts, only for the same person and code, and is cleared', async () => {
  const { db, sql } = await service();
  const keys = await openKeys(await createCode());
  await new Device(sql, keys).sync();
  const post = (body: object) => handParcel(sql, 'user_1', JSON.parse(JSON.stringify(body)));
  const data = Buffer.alloc(4_000_000, 'plan').toString('base64');
  const parts = await sendParcel(keys, post, 'f', data);
  assert.equal(parts, 3);
  const { rows } = await db.query<{ id: string; sealed: string }>(
    'select id, sealed from maxelle.parcels',
  );
  assert.equal(rows.length, 3);
  assert.ok(
    rows.every(
      ({ sealed }) => sealed.length <= limits.part && !sealed.includes('cGxhbnBsYW5wbGFu'),
    ),
  );
  assert.equal(await takeParcel(keys, post, 'f', 2), undefined);
  const stranger = await openKeys(await createCode());
  await assert.rejects(takeParcel(stranger, post, 'f', 3), /different sync code/);
  assert.equal(await takeParcel(keys, post, 'f', 3), data);
  assert.equal((await db.query('select 1 from maxelle.parcels')).rows.length, 0);
  await sendParcel(keys, post, 'f', 'QUJD');
  await db.query("update maxelle.parcels set created_at = now() - interval '2 hours'");
  assert.equal(await takeParcel(keys, post, 'f', 1), undefined);
  await db.close();
});

test('files on their way have a limit', async () => {
  const { db, sql } = await service();
  const keys = await openKeys(await createCode());
  await new Device(sql, keys).sync();
  await db.query(
    "insert into maxelle.parcels (user_id, id, sealed) values ('user_1', 'x', repeat('a', 40000000))",
  );
  await assert.rejects(
    sendParcel(keys, (body) => handParcel(sql, 'user_1', body), 'f', 'QUJD'),
    /Too many files/,
  );
  await db.close();
});

test('places sync by name, an older device keeps them, and deletes take the links along', async () => {
  const { sql } = await service();
  const keys = await openKeys(await createCode());
  let start = addTask(createWorkspace(), { id: 't1', title: 'Batteries' });
  start = setPlaceOf(start, 'task', 't1', { name: 'Shop', remind: 'arrive' });
  const phone = new Device(sql, keys, start);
  const old = new Device(sql, keys);
  await phone.sync();
  await old.sync();
  // As a version before places left it: the history moved on and the records are not here.
  old.state.format = 8;
  for (const [id, { key }] of Object.entries(old.state.known))
    if (key.startsWith('place')) delete old.state.known[id];
  delete old.workspace.places;
  delete old.workspace.placeLinks;
  old.workspace = updateTask(old.workspace, 't1', { title: 'AA batteries' });
  await old.sync();
  await phone.sync();
  for (const { workspace } of [old, phone]) {
    assert.equal(recordPlace(workspace, 'task', 't1')?.place.name, 'Shop');
    assert.equal(workspace.tasks[0]!.title, 'AA batteries');
  }

  const everything = await synchronizeAccount(sql, 'user_1', {
    proof: keys.proof,
    cursor: 0,
    push: [],
  });
  const opened = await Promise.all(
    everything.changes.flatMap(({ id, sealed }) => (sealed ? [keys.open(id, sealed)] : [])),
  );
  assert.ok(opened.some((record) => (record as { key: string }).key === 'placelink:task:t1'));
  assert.doesNotMatch(JSON.stringify(opened), /latitude|longitude|radius|address/);

  // A device that does not know links deletes the task and leaves the link behind.
  old.workspace = removeTask(old.workspace, 't1');
  for (const [id, { key }] of Object.entries(old.state.known))
    if (key.startsWith('placelink:')) delete old.state.known[id];
  delete old.workspace.placeLinks;
  await old.sync();
  await phone.sync();
  assert.deepEqual(phone.workspace.placeLinks, []);

  phone.workspace = removePlace(phone.workspace, phone.workspace.places![0]!.id);
  await phone.sync();
  await old.sync();
  assert.deepEqual(old.workspace.places, []);
});

test('what two computers noted in one project is kept from both', () => {
  const note = (at: string) => ({ at, what: 'merged', number: 1, title: '', by: '' });
  const base = { id: 'p', log: [note('1')] };
  const local = { id: 'p', log: [note('1'), note('3')] };
  const remote = { id: 'p', log: [note('1'), note('2')] };
  assert.deepEqual(mergeRecord(base, local, remote), {
    id: 'p',
    log: [note('1'), note('2'), note('3')],
  });
});
