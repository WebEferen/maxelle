import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMessage,
  addTask,
  assistantOf,
  createRoom,
  createWorkspace,
  mindOf,
  parseWorkspace,
  proactiveOf,
  setConsent,
  setRoutineSources,
  type ModelChoice,
  type Workspace,
} from '@maxelle/core';
import {
  freshState,
  synchronize,
  type SyncAnswer,
  type SyncRequest,
} from '../../../packages/sync/engine.js';
import { createCode, openKeys, type Keys } from '../../../packages/sync/seal.js';
import { Assistant } from './assistant.js';
import { followSources, LoopReader, mergeProactive } from './proactive.js';

const now = new Date(2026, 11, 22, 10, 0);
const later = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
const reload = (state: Workspace) => parseWorkspace(JSON.parse(JSON.stringify(state)));

function harness(initial: Workspace) {
  const box = { state: initial, at: now };
  const assistant = new Assistant({
    current: () => box.state,
    commit: async (change) => {
      box.state = reload(change(box.state));
    },
    now: () => box.at,
  });
  return { box, assistant };
}
const overdue = () =>
  addTask(createWorkspace(), {
    id: 'tax',
    title: 'File the tax form',
    date: '2026-12-22',
    time: '09:00',
  });

async function enabled(initial = overdue()) {
  const made = harness(initial);
  await made.assistant.configureAttention({ enabled: true });
  await made.assistant.tick(true);
  return made;
}

/** A conversation read after the person allowed it. */
function talk(provider: ModelChoice['provider'] = 'ollama') {
  let state = setConsent(createWorkspace(), { openItems: true });
  state = { ...state, settings: { ...state.settings, provider, model: 'm' } };
  state = createRoom(state, { id: 'room', title: 'Ana', agentIds: ['maxelle'], createdAt: now });
  return state;
}
const say = (state: Workspace, at: Date) =>
  addMessage(
    addMessage(state, 'room', {
      id: 'u1',
      role: 'user',
      text: 'I have to answer Ana by 2026-12-22.',
      createdAt: at,
    }),
    'room',
    { id: 'a1', role: 'assistant', agentId: 'maxelle', text: 'Noted.', createdAt: at },
  );
const found = JSON.stringify({
  loops: [{ item: 'm1', kind: 'reply', title: 'Ana', due: '2026-12-22', dueQuote: '2026-12-22' }],
});
function reader(box: { state: Workspace }, calls: ModelChoice[] = []) {
  return new LoopReader({
    current: () => box.state,
    commit: async (change) => {
      box.state = reload(change(box.state));
    },
    reply: async (choice) => {
      calls.push(choice);
      return '```json\n' + found + '\n```';
    },
    now: () => later(1),
  });
}

test('a workspace from before loads and nothing is added to it', () => {
  const old = JSON.parse(JSON.stringify(createWorkspace())) as Record<string, unknown>;
  assert.equal('proactive' in old, false);
  const loaded = parseWorkspace(old);
  assert.equal(loaded.proactive, undefined);
  assert.equal(followSources(loaded, now), loaded);
});

test('stored offers are read strictly', async () => {
  const { box, assistant } = await enabled();
  await assistant.offerShown(assistant.view.offer!);
  const stored = JSON.parse(JSON.stringify(box.state));
  stored.proactive.outcomes[0].kind = 'send-money';
  assert.throws(() => parseWorkspace(stored), /proactive\.outcomes\.kind/);
});

test('an offer is made once, says why and does not return after it is left alone', async () => {
  const { box, assistant } = await enabled();
  const offer = assistant.view.offer!;
  assert.equal(offer.proposal.title, 'Review File the tax form');
  assert.ok(offer.proposal.why.what && offer.proposal.why.whyNow);
  await assistant.offerShown(offer);
  await assistant.offerShown(offer);
  assert.equal(proactiveOf(box.state).outcomes.length, 1);
  box.at = later(45);
  assistant.refresh(true);
  assert.equal(assistant.view.offer, undefined);
});

test('focus time and quiet hours bring no offer and no notification', async () => {
  for (const patch of [
    { focusUntil: later(60).toISOString() },
    { quietStart: '09:00', quietEnd: '11:00' },
  ]) {
    const { assistant } = harness(overdue());
    await assistant.configureAttention({ enabled: true, notifications: true, ...patch });
    await assistant.tick(true);
    assert.equal(assistant.view.offer, undefined);
    assert.equal(assistant.notification(), undefined);
  }
});

test('"Don’t ask about this" holds after a reload, on a later day and after a sync', async () => {
  const movable = addTask(overdue(), { id: 'desk', title: 'Sort the desk', date: '2026-12-22' });
  const { box, assistant } = await enabled(movable);
  const other = reload(box.state);
  await assistant.answerOffer(assistant.view.offer!, 'dismissed');
  for (const at of [later(1), later(3 * 24 * 60)]) {
    const again = harness(reload(box.state));
    again.box.at = at;
    await again.assistant.tick(true);
    assert.notEqual(again.assistant.view.offer?.proposal.subjects[0], 'tax');
  }

  // The other computer learns it through the encrypted sync.
  const keys = await openKeys(await createCode());
  const send = service();
  const mine = await synchronize(box.state, freshState(), keys, send);
  const theirs = await synchronize(other, freshState(), keys, send);
  const joined = {
    ...theirs.workspace,
    proactive: mergeProactive(proactiveOf(other), proactiveOf(theirs.workspace)),
  };
  assert.equal(proactiveOf(joined).outcomes[0]?.response, 'dismissed');
  const second = harness(reload(joined));
  await second.assistant.tick(true);
  assert.notEqual(second.assistant.view.offer?.proposal.subjects[0], 'tax');
  assert.ok(mine.workspace.proactive);
});

/** Enough of the sync service to carry records between two devices. */
function service() {
  const records = new Map<string, { seq: number; sealed: string | null }>();
  let seq = 0;
  return async (request: SyncRequest): Promise<SyncAnswer> => {
    const accepted: Record<string, number> = {};
    for (const change of request.push)
      if ((records.get(change.id)?.seq ?? 0) === change.base) {
        records.set(change.id, { seq: ++seq, sealed: change.sealed });
        accepted[change.id] = seq;
      }
    const changes = [...records]
      .filter(([id, record]) => record.seq > request.cursor && !(id in accepted))
      .map(([id, record]) => ({ id, ...record }));
    return { cursor: seq, changes, more: false, accepted };
  };
}

test('what was read from conversations is not among the answers that sync', async () => {
  const box = harness(followSources(talk(), now));
  await box.assistant.configureAttention({ enabled: true });
  box.box.state = say(box.box.state, later(1));
  await reader(box.box).run('room');
  assert.equal(proactiveOf(box.box.state).loops.length, 1);
  const sealed: unknown[] = [];
  const keys = await openKeys(await createCode());
  const watched: Keys = {
    ...keys,
    seal: (id, value) => (sealed.push(value), keys.seal(id, value)),
  };
  const withAnswers = harness(
    addTask(box.box.state, { id: 'tax', title: 'Tax', date: '2026-12-22', time: '09:00' }),
  );
  await withAnswers.assistant.configureAttention({ enabled: true });
  await withAnswers.assistant.tick(true);
  await withAnswers.assistant.offerShown(withAnswers.assistant.view.offer!);
  await synchronize(withAnswers.box.state, freshState(), watched, service());
  const choices = sealed.find(
    (entry) => (entry as { key: string }).key === 'proactive:choices',
  ) as { value: Record<string, unknown> };
  assert.deepEqual(Object.keys(choices.value).sort(), ['forgotten', 'muted', 'outcomes', 'pins']);
});

test('conversations are read only with consent, by a model that already answers there', async () => {
  const calls: ModelChoice[] = [];
  const off = {
    state: say(
      createRoom(createWorkspace(), {
        id: 'room',
        title: 'Ana',
        agentIds: ['maxelle'],
        createdAt: now,
      }),
      later(1),
    ),
  };
  const quiet = reader(off, calls);
  await quiet.run('room');
  assert.equal(calls.length, 0);

  // Learning from conversations is a narrower consent and does not cover reading them.
  const learning = harness(
    followSources(
      setRoutineSources(setConsent(talk(), { openItems: false }), true, ['threads']),
      now,
    ),
  );
  await learning.assistant.configureAttention({ enabled: true });
  learning.box.state = say(learning.box.state, later(1));
  await reader(learning.box, calls).run('room');
  assert.equal(calls.length, 0);

  // Messages written before the switch was turned on are left alone.
  const earlier = { state: followSources(say(talk(), now), later(5)) };
  const unused = harness(earlier.state);
  await unused.assistant.configureAttention({ enabled: true });
  await reader(unused.box, calls).run('room');
  assert.equal(calls.length, 0);

  const on = harness(followSources(talk(), now));
  await on.assistant.configureAttention({ enabled: true });
  on.box.state = say(on.box.state, later(1));
  await reader(on.box, calls).run('room');
  assert.deepEqual(
    calls.map((choice) => choice.provider),
    ['ollama'],
  );
  await on.assistant.tick(true);
  assert.match(on.assistant.view.offer!.proposal.title, /Ana/);
  assert.ok(
    mindOf(on.box.state).nodes.some((node) => node.actions[0]?.action === 'assist-loop-forget'),
  );

  on.box.state = setConsent(on.box.state, { openItems: false });
  on.box.at = later(3);
  await on.assistant.tick(true);
  assert.equal(proactiveOf(on.box.state).loops.length, 0);
});

test('a forgotten item is gone and a reply is drafted only as a request to send', async () => {
  const on = harness(followSources(talk(), now));
  await on.assistant.configureAttention({ enabled: true });
  on.box.state = say(on.box.state, later(1));
  await reader(on.box).run('room');
  on.box.at = later(2);
  await on.assistant.tick(true);
  const offer = on.assistant.view.offer!;
  assert.equal(offer.proposal.action, 'draft-reply');
  const before = on.box.state.rooms;
  const step = await on.assistant.doOffer(offer, offer.proposal, true);
  assert.deepEqual(step, { draft: 'room', text: 'Draft a reply for me: Ana' });
  assert.deepEqual(on.box.state.rooms, before);
  const calls: ModelChoice[] = [];
  const asked = addMessage(on.box.state, 'room', {
    id: 'ask',
    role: 'user',
    text: 'text' in step ? step.text : '',
    createdAt: later(3),
  });
  const again = { state: asked };
  const second = reader(again, calls);
  await second.run('room');
  assert.equal(proactiveOf(again.state).loops.length, 1);
  await on.assistant.forgetLearned({ record: proactiveOf(on.box.state).loops[0]!.id });
  assert.equal(proactiveOf(on.box.state).loops.length, 0);
});

test('a change is refused without a click and happens once with it', async () => {
  let state = createWorkspace();
  for (let i = 0; i < 24; i++)
    state = addTask(state, { id: 'task' + i, title: 'Task ' + i, date: '2026-12-22' });
  const { box, assistant } = await enabled(state);
  const offer = assistant.view.offer!;
  const move = [offer.proposal, ...(offer.proposal.items ?? [])].find(
    (p) => p.action === 'move-task',
  )!;
  assert.ok(move, offer.proposal.action);
  const before = box.state.tasks;
  await assert.rejects(assistant.doOffer(offer, move, false), /needs your click/);
  assert.deepEqual(box.state.tasks, before);
  await assistant.doOffer(offer, move, true);
  assert.equal(box.state.tasks.find((task) => task.id === move.subjects[0])?.date, '2026-12-23');
  assert.equal(assistantOf(box.state).actions.at(-1)?.kind, 'moved');
});

test('how far to go is pinned per kind and forgetting takes it back', async () => {
  const { box, assistant } = await enabled();
  await assistant.pinHelp('review', 'prepare');
  await assistant.answerOffer(assistant.view.offer!, 'dismissed');
  assert.equal(proactiveOf(box.state).pins[0]?.level, 'prepare');
  box.at = later(5);
  await assistant.forgetLearned({ kind: 'review' });
  assert.deepEqual(proactiveOf(box.state).pins, []);
  box.at = later(6);
  await assistant.tick(true);
  assert.equal(assistant.view.offer?.proposal.subjects[0], 'tax');
});
