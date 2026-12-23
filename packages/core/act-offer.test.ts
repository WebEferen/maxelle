import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from './index.js';

const gmail = { id: 'gmail', name: 'Gmail', verbs: ['mail-draft', 'mail-send'] } as const;
const days = { id: 'cal', name: 'Google Calendar', verbs: ['event'] } as const;
const block = (value: unknown) => 'Ready.\n```maxelle-act\n' + JSON.stringify(value) + '\n```';
const mail = { service: 'gmail', kind: 'mail', to: ['Ana <ana@example.com>'], body: 'Hi' };

test('a mail is prepared only for a connected service that writes mail', () => {
  assert.deepEqual(core.extractAct(block(mail), [gmail]).act?.kind, 'mail');
  assert.deepEqual(core.extractAct(block(mail), []), { text: 'Ready.', invalid: true });
  assert.equal(core.extractAct(block({ ...mail, service: 'cal' }), [days]).act, undefined);
  assert.deepEqual(core.extractAct('Plain', [gmail]), { text: 'Plain' });
});

test('one wrong address stops the whole mail', () => {
  const to = ['ana@example.com', 'not an address'];
  assert.equal(core.extractAct(block({ ...mail, to }), [gmail]).act, undefined);
  const { act } = core.extractAct(block(mail), [gmail]);
  assert.ok(act?.kind === 'mail');
  assert.deepEqual(act.to, ['ana@example.com']);
});

test('an event needs a real beginning before its end', () => {
  const event = { service: 'cal', kind: 'event', title: 'Lunch', start: '2026-01-09T13:00' };
  assert.ok(core.extractAct(block({ ...event, end: '2026-01-09T14:00' }), [days]).act);
  for (const end of ['2026-01-09T12:00', 'later', '2026-13-40T10:00'])
    assert.equal(core.extractAct(block({ ...event, end }), [days]).act, undefined);
});

test('an approved act starts once, survives saving and reaches the audit', () => {
  let state = core.createRoom(core.createWorkspace(), {
    id: 'r',
    title: 'T',
    agentIds: ['maxelle'],
  });
  state = core.addMessage(state, 'r', {
    id: 'm',
    role: 'assistant',
    agentId: 'maxelle',
    text: 'x',
  });
  const offer = core.extractAct(block(mail), [gmail]).act!;
  state = core.setAct(state, 'r', 'm', { state: 'asked', offer });
  state = core.parseWorkspace(structuredClone(state));
  assert.throws(() => core.startAct(state, 'r', 'm', 'event'), /fit/);
  const started = core.startAct(state, 'r', 'm', 'mail-send');
  assert.throws(() => core.startAct(started, 'r', 'm', 'mail-send'), /already/);
  const sent = core.setAct(started, 'r', 'm', { state: 'done', offer, verb: 'mail-send' });
  const { audit } = core.observeAudit(started, sent);
  assert.match(audit?.at(-1)?.text ?? '', /^Sent a mail to ana@example\.com/);
  assert.match(core.actNote(sent.rooms[0].messages[0].act), /was sent/);
});

test('a change comes only from the tools, and is shown and kept whole', () => {
  const args = { teamId: 'Web', labels: ['bug', 'ui'], links: [{ url: 'https://a.example' }] };
  const change = {
    service: 'linear',
    kind: 'change',
    tool: 'save_issue',
    title: 'Save issue',
    args,
  };
  const linear = { id: 'linear', name: 'Linear', verbs: ['change'] } as const;
  assert.equal(core.extractAct(block(change), [linear]).act, undefined);
  const offer = core.decodeOffer({ ...change, serviceName: 'Linear', verbs: ['change'] });
  assert.ok(offer?.kind === 'change');
  // What nobody called safe is treated as something that cannot be undone.
  assert.equal(offer.risky, true);
  assert.deepEqual(offer.args, args);
  assert.deepEqual(
    core.changeLines(offer).map(({ label }) => label),
    ['Team id', 'Labels', 'Links'],
  );
  assert.match(core.changeLines(offer)[2].value, /https:\/\/a\.example/);
  const large = { ...change, args: { text: 'x'.repeat(20_001) } };
  const cut = core.decodeOffer({ ...large, serviceName: 'Linear', verbs: ['change'] });
  assert.equal(cut, undefined);
});
