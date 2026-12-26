import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '@maxelle/core';
import type { ApprovalKey, Workspace } from '@maxelle/core';
import { freshState, synchronize, type Send } from '../../../packages/sync/engine.js';
import { createCode, openKeys, type Keys } from '../../../packages/sync/seal.js';
import { createApprovals } from '../../../packages/runtime/approvals.js';
import type { Vault } from '../../../packages/integrations/vault.js';
import { Approvals } from './approvals.js';

/** The sync service as far as two devices need it: versions, and no overwrite of a newer one. */
function service(): Send {
  const records = new Map<string, { seq: number; sealed: string | null }>();
  let seq = 0;
  return async ({ cursor, push }) => {
    const accepted: Record<string, number> = {};
    for (const { id, base, sealed } of push)
      if ((records.get(id)?.seq ?? 0) === base) {
        records.set(id, { seq: ++seq, sealed });
        accepted[id] = seq;
      }
    const changes = [...records]
      .filter(([, record]) => record.seq > cursor)
      .map(([id, record]) => ({ id, ...record }))
      .sort((a, b) => a.seq - b.seq);
    return { cursor: seq, more: false, accepted, changes };
  };
}

function device(start: Workspace, send: Send, keys: Keys) {
  let state = freshState();
  const self = {
    workspace: start,
    online: true,
    async sync() {
      if (!self.online) return false;
      const result = await synchronize(self.workspace, state, keys, send);
      self.workspace = result.workspace;
      state = result.state;
      return true;
    },
  };
  return self;
}

const computer = { id: 'mac', name: 'Studio Mac' };
const mail = {
  kind: 'mail' as const,
  service: 'gmail-1',
  serviceName: 'Gmail',
  verbs: ['mail-draft' as const, 'mail-send' as const],
  to: ['ana@example.com'],
  cc: [],
  subject: 'Friday',
  body: 'Three works.',
  replyTo: '',
};

async function setup() {
  let workspace = core.createRoom(core.createWorkspace(), {
    id: 'r',
    title: 'Ana',
    agentIds: ['maxelle'],
  });
  workspace = core.addMessage(workspace, 'r', { id: 'm1', role: 'user', text: 'Write to Ana' });
  workspace = core.addMessage(workspace, 'r', {
    id: 'm2',
    role: 'assistant',
    agentId: 'maxelle',
    text: 'Ready.',
  });
  workspace = core.setAct(workspace, 'r', 'm2', { state: 'asked', offer: mail });
  const send = service();
  const keys = await openKeys(await createCode());
  const mac = device(workspace, send, keys);
  await mac.sync();
  const phone = device(core.createWorkspace(), send, keys);
  await phone.sync();
  const kept = new Map<string, string>();
  const rows: Vault = {
    get: (id) => kept.get(id),
    set: (id, _, value) => void kept.set(id, value),
    delete: (id) => void kept.delete(id),
  };
  const runtime = createApprovals({ vault: rows, durable: true });
  const carried: string[] = [];
  const installed = ['gmail-1'];
  const approvals = new Approvals({
    device: () => computer,
    current: () => mac.workspace,
    update: async (change) => void (mac.workspace = change(mac.workspace)),
    sync: () => mac.sync(),
    services: async () => installed,
    ready: () => true,
    async carry(roomId, messageId, answer) {
      carried.push(answer);
      mac.workspace = core.setAct(mac.workspace, roomId, messageId, {
        state: 'done',
        verb: 'mail-send',
        offer: mail,
      });
    },
    vault: {
      list: async () => runtime.view().phones,
      add: async (name, device) => runtime.add({ name, computer: device }),
      remove: async (id) => runtime.remove({ id }).phones,
      allow: async (id, views) => runtime.allow({ id, ...views }).phones,
      marks: async (id) => (await runtime.marks({ computer: id })).marks,
      check: async (id, decision) => (await runtime.check({ computer: id, decision })).known,
      use: async (id, decision) => (await runtime.use({ computer: id, decision })).fresh,
    },
  });
  const key = core.approvalKey(await approvals.add('Phone'))!;
  const decide = async (answer = 'mail-send', using: ApprovalKey = key, now = new Date()) => {
    const made = await core.makeDecision(phone.workspace, 'r', 'm2', answer, [using], now);
    phone.workspace = core.addDecision(phone.workspace, made!);
    return made!;
  };
  const card = (on: { workspace: Workspace }) => on.workspace.rooms[0]!.messages[1]!.act!;
  const decision = () => core.decisionFor(phone.workspace, 'm2');
  return { mac, phone, approvals, runtime, kept, carried, installed, key, decide, card, decision };
}

test('a yes from the phone is carried out once, also after a second tap and a replay', async () => {
  const s = await setup();
  const first = await s.decide();
  await s.decide();
  assert.equal(s.phone.workspace.decisions?.length, 1);
  await s.phone.sync();
  await s.mac.sync();
  await s.approvals.tend();
  await s.approvals.tend();
  assert.deepEqual(s.carried, ['mail-send']);
  await s.phone.sync();
  assert.equal(s.card(s.phone).state, 'done');
  assert.equal(s.decision(), undefined);

  // The same signed answer again, with the card put back as it was by someone who can write.
  s.mac.workspace = core.setAct(s.mac.workspace, 'r', 'm2', { state: 'asked', offer: mail });
  s.mac.workspace = core.addDecision(s.mac.workspace, first);
  await s.approvals.tend();
  assert.deepEqual(s.carried, ['mail-send']);
  assert.match(core.decisionFor(s.mac.workspace, 'm2')!.reason!, /already used/);
});

test('a card that changed after the answer is not carried out, and the phone hears why', async () => {
  const s = await setup();
  await s.decide();
  s.mac.workspace = core.setAct(s.mac.workspace, 'r', 'm2', {
    state: 'asked',
    offer: { ...mail, to: ['eve@example.com'] },
  });
  await s.mac.sync();
  await s.phone.sync();
  await s.mac.sync();
  await s.approvals.tend();
  assert.deepEqual(s.carried, []);
  await s.phone.sync();
  assert.equal(s.decision()!.state, 'refused');
  assert.match(s.decision()!.reason!, /changed/);
});

test('a removed or unknown phone decides nothing', async () => {
  const s = await setup();
  await s.decide();
  await s.approvals.remove(s.approvals.phones()[0]!.id);
  await s.phone.sync();
  await s.mac.sync();
  await s.approvals.tend();
  assert.match(core.decisionFor(s.mac.workspace, 'm2')!.reason!, /does not accept approvals/);
  await s.decide('mail-send', { computer, secret: 'f'.repeat(64) });
  assert.deepEqual(s.carried, []);
});

test('an answer older than a day is not carried out', async () => {
  const s = await setup();
  await s.decide('mail-send', s.key, new Date(Date.now() - 25 * 3_600_000));
  await s.phone.sync();
  await s.mac.sync();
  await s.approvals.tend();
  assert.deepEqual(s.carried, []);
  assert.match(core.decisionFor(s.mac.workspace, 'm2')!.reason!, /more than a day/);
});

test('with the computer off the answer waits, can be taken back, and then does nothing', async () => {
  const s = await setup();
  s.mac.online = false;
  const made = await s.decide();
  await s.phone.sync();
  assert.equal(s.decision()!.state, 'waiting');
  s.phone.workspace = core.withdrawDecision(s.phone.workspace, made.id);
  await s.phone.sync();
  s.mac.online = true;
  await s.mac.sync();
  await s.approvals.tend();
  assert.deepEqual(s.carried, []);

  // A new answer counts again.
  await s.decide();
  await s.phone.sync();
  await s.mac.sync();
  await s.approvals.tend();
  assert.deepEqual(s.carried, ['mail-send']);
});

test('a take back that reaches the service first beats a computer that was about to start', async () => {
  const s = await setup();
  const made = await s.decide();
  await s.phone.sync();
  await s.mac.sync();
  s.phone.workspace = core.withdrawDecision(s.phone.workspace, made.id);
  await s.phone.sync();
  await s.approvals.tend();
  assert.deepEqual(s.carried, []);
});

test('nothing is carried out while the claim cannot reach the service', async () => {
  const s = await setup();
  await s.decide();
  await s.phone.sync();
  await s.mac.sync();
  s.mac.online = false;
  await s.approvals.tend();
  assert.deepEqual(s.carried, []);
  s.mac.online = true;
  await s.mac.sync();
  await s.approvals.tend();
  assert.deepEqual(s.carried, ['mail-send']);
});

test('a service that is not connected here is said so', async () => {
  const s = await setup();
  s.installed.length = 0;
  await s.decide();
  await s.phone.sync();
  await s.mac.sync();
  await s.approvals.tend();
  assert.deepEqual(s.carried, []);
  assert.match(core.decisionFor(s.mac.workspace, 'm2')!.reason!, /Gmail is not connected/);
});

test('the pairing text carries the computer and nothing else opens as one', () => {
  const key = { computer: { id: 'mac', name: 'My Mac.local' }, secret: 'a'.repeat(64) };
  assert.deepEqual(core.approvalKey(core.approvalText({ ...key, computer })), {
    ...key,
    computer,
  });
  assert.equal(core.approvalKey('MAXELLE-SYNC:abc'), undefined);
});

test('the question of a service goes to the phone and only its own answers are taken', async () => {
  const s = await setup();
  const question = {
    id: 'q1',
    title: 'Send it?',
    text: 'Gmail asks.',
    choices: [{ value: 'ALLOW', label: 'Allow' }],
  };
  s.mac.workspace = core.setAct(s.mac.workspace, 'r', 'm2', {
    state: 'asked',
    offer: mail,
    verb: 'mail-send',
    question,
  });
  await s.mac.sync();
  await s.phone.sync();
  assert.deepEqual(s.card(s.phone).question, question);
  await s.decide('mail-send');
  await s.phone.sync();
  await s.mac.sync();
  await s.approvals.tend();
  assert.deepEqual(s.carried, []);
  await s.phone.sync();
  await s.decide('choice:ALLOW');
  await s.phone.sync();
  await s.mac.sync();
  await s.approvals.tend();
  assert.deepEqual(s.carried, ['choice:ALLOW']);
});

test('the runtime gives a secret once, and says yes to one answer once', async () => {
  const s = await setup();
  assert.doesNotMatch(JSON.stringify(s.runtime.view()), new RegExp(s.key.secret));
  const made = await s.decide();
  const asked = { computer: 'mac', decision: made };
  assert.deepEqual(await s.runtime.check(asked), { known: true });
  assert.deepEqual(await s.runtime.check({ ...asked, computer: 'other' }), { known: false });
  assert.deepEqual(await s.runtime.check({ ...asked, decision: { ...made, answer: 'allow' } }), {
    known: false,
  });
  assert.deepEqual(await s.runtime.use(asked), { fresh: true });
  assert.deepEqual(await s.runtime.use(asked), { fresh: false });
  assert.match(s.kept.get('approvals:used')!, new RegExp(made.id));
  assert.throws(
    () =>
      createApprovals({
        vault: { get: () => undefined, set() {}, delete() {} },
        durable: false,
      }).add({ computer }),
    /cannot keep the secret/,
  );
});

test('a phone learns that it may watch only once the computer allows it, and loses it with it', async () => {
  const s = await setup();
  const [phone] = s.approvals.phones();
  const may = async () => {
    await s.mac.sync();
    await s.phone.sync();
    return core.mayWatch(s.phone.workspace, s.key);
  };
  assert.equal(await may(), false);
  await s.approvals.allow(phone!.id, 'cloud');
  assert.equal(await may(), true);
  assert.equal(await core.mayWatch(s.phone.workspace, { ...s.key, secret: 'b'.repeat(64) }), false);
  const views = () => {
    const { watch, screen, control } = s.approvals.phones()[0]!;
    return [watch, screen, control];
  };
  await s.approvals.allow(phone!.id, 'control');
  assert.deepEqual(views(), [true, false, true]);
  await s.approvals.allow(phone!.id, 'screen');
  await s.approvals.allow(phone!.id, 'watch');
  assert.deepEqual(views(), [false, false, false]);
  await s.approvals.remove(phone!.id);
  assert.equal(await may(), false);
});
