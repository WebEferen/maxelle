import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '@maxelle/core';
import { freshState, synchronize, type Send } from '../../../packages/sync/engine.js';
import { createCode, openKeys } from '../../../packages/sync/seal.js';
import { Questions } from './questions.js';

const computer = { id: 'mac', name: 'Studio Mac' };
const key = { computer, secret: 'a'.repeat(64) };
const asked = {
  id: 'ask-1',
  roomId: 'r',
  agentId: 'maxelle',
  text: 'Press "Pay"?',
  ...core.runQuestion('approve'),
};

function setup(wanted = true) {
  let workspace = core.createRoom(core.createWorkspace(), {
    id: 'r',
    title: 'Table',
    agentIds: ['maxelle'],
  });
  const answers: string[] = [];
  const questions = new Questions({
    device: () => computer,
    wanted: async () => wanted,
    current: () => workspace,
    update: async (change) => void (workspace = change(workspace)),
  });
  const judge = async (decision: core.Decision) =>
    core.judgeDecision(workspace, decision, {
      computer,
      known: await core.signedBy(key.secret, computer.id, decision),
      has: () => true,
    });
  return {
    questions,
    answers,
    judge,
    open: () => questions.open(asked, async (value) => void answers.push(value)),
    decide: (answer = 'allow', keys = [key]) =>
      core.makeDecision(workspace, 'r', 'ask-1', answer, keys),
    workspace: () => workspace,
    change: (next: core.Workspace) => (workspace = next),
  };
}

test('a question is signed for the computer that asks, and answers only as asked', async () => {
  const s = setup();
  await s.open();
  assert.equal(core.openQuestions(s.workspace()).length, 1);
  const other = { computer: { id: 'pc', name: 'PC' }, secret: 'b'.repeat(64) };
  const made = (await s.decide('allow', [key, other]))!;
  assert.equal(made.card, 'question');
  assert.deepEqual(
    made.signs.map((sign) => sign.computer),
    ['mac'],
  );
  assert.equal((await s.judge(made)).kind, 'carry');
  assert.equal((await s.judge((await s.decide('mail-send'))!)).kind, 'refuse');
  assert.equal(await s.decide('allow', [other]), undefined);

  const before = s.workspace();
  s.change(core.askQuestion(before, { ...before.questions![0]!, text: 'Press "Pay 900"?' }));
  assert.match(JSON.stringify(await s.judge(made)), /changed/);
});

test('a question ends with its task, and an answer given late does nothing', async () => {
  const s = setup();
  await s.open();
  const made = (await s.decide())!;
  await s.questions.answer('ask-1', 'allow');
  assert.deepEqual(s.answers, ['allow']);
  await s.questions.close('ask-1');
  assert.deepEqual(s.workspace().questions, []);
  assert.equal((await s.judge(made)).kind, 'drop');
  await assert.rejects(s.questions.answer('ask-1', 'allow'), /closed/);
  assert.equal(await s.decide(), undefined);
});

test('nothing is published without a phone, and leftovers of a closed app go', async () => {
  const quiet = setup(false);
  await quiet.open();
  assert.equal(quiet.workspace().questions, undefined);

  const s = setup();
  const left = { ...asked, id: 'old', at: new Date().toISOString(), by: computer };
  s.change(core.askQuestion(s.workspace(), left));
  await s.open();
  await s.questions.tidy();
  assert.deepEqual(
    s.workspace().questions!.map(({ id }) => id),
    ['ask-1'],
  );
  const later = new Date(Date.now() + core.questionLife);
  assert.deepEqual(core.openQuestions(s.workspace(), later), []);
});

test('a question reaches the phone sealed, and leaves it when the task ends', async () => {
  const records = new Map<string, { seq: number; sealed: string | null }>();
  let seq = 0;
  const send: Send = async ({ cursor, push }) => {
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
  const keys = await openKeys(await createCode());
  const s = setup();
  await s.open();
  let macState = freshState();
  let phoneState = freshState();
  let phone = core.createWorkspace();
  const sync = async () => {
    const mac = await synchronize(s.workspace(), macState, keys, send);
    s.change(mac.workspace);
    macState = mac.state;
    const other = await synchronize(phone, phoneState, keys, send);
    phone = other.workspace;
    phoneState = other.state;
  };
  await sync();
  assert.equal(phone.questions?.[0]?.text, asked.text);
  assert.doesNotMatch(JSON.stringify([...records]), /Pay/);
  await s.questions.close('ask-1');
  await sync();
  assert.deepEqual(core.openQuestions(phone), []);
});
