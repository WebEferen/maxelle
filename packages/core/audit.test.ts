import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addMessage,
  createRoom,
  createWorkspace,
  decodeWork,
  diffCount,
  diffLines,
  earlierFile,
  observeAudit,
  parseWorkspace,
  deleteRoom,
  undoPlan,
  acceptPlan,
  proposePlan,
  workLimits,
  workOf,
  type Workspace,
} from './index.js';

const file = (id: number, name: string) => ({ id: String(id).padStart(36, '0'), name, size: 3 });
function room(): { state: Workspace; id: string } {
  const state = createRoom(createWorkspace(), { title: 'Trip', agentIds: ['maxelle'] });
  return { state, id: state.rooms[0].id };
}

test('a diff keeps what stayed and finds every changed line', () => {
  const lines = diffLines('a\nb\nc\nd', 'a\nx\nc\nd\ne\n');
  assert.deepEqual(
    lines.map((line) => line.kind[0] + line.text),
    ['sa', 'rb', 'ax', 'sc', 'sd', 'ae'],
  );
  assert.deepEqual(diffCount(lines), { added: 2, removed: 1 });
  assert.deepEqual(diffCount(diffLines('a\r\nb\r\n', '\ufeffa\nb')), { added: 0, removed: 0 });
  assert.deepEqual(diffCount(diffLines('', 'a')), { added: 1, removed: 0 });
});

test('either version can be rebuilt from the diff, also when it is too long to compare', () => {
  for (const size of [40, 3000]) {
    const old = Array.from({ length: size }, (_, index) => `line ${(index * 7) % 11}`);
    const now = old.flatMap((line, index) =>
      index % 5 === 0 ? [] : index % 3 ? [line] : [line, 'new'],
    );
    const lines = diffLines(old.join('\n'), now.join('\n'));
    const side = (skip: string) =>
      lines.filter((line) => line.kind !== skip).map((line) => line.text);
    assert.deepEqual(side('added'), old);
    assert.deepEqual(side('removed'), now);
  }
});

test('a new version is compared with the newest file of that name', () => {
  const { state, id } = room();
  const say = (s: Workspace, role: 'user' | 'assistant', files: ReturnType<typeof file>[]) =>
    addMessage(s, id, { role, agentId: 'maxelle', text: 'x', files });
  let next = say(state, 'user', [file(1, 'Plan.pdf'), file(2, 'notes.md')]);
  assert.equal(earlierFile(next.rooms[0].messages, 'plan.pdf'), undefined);
  assert.equal(earlierFile(next.rooms[0].messages, 'Notes.md')?.id, file(2, '').id);
  next = say(say(next, 'assistant', [file(3, 'Plan.pdf')]), 'assistant', [file(4, 'Plan.pdf')]);
  assert.equal(earlierFile(next.rooms[0].messages, 'plan.pdf')?.id, file(4, '').id);
});

test('the log records what an agent did, and keeps it when the conversation goes', () => {
  const { state, id } = room();
  const from = file(1, '').id;
  let next = observeAudit(
    state,
    addMessage(state, id, {
      role: 'assistant',
      agentId: 'maxelle',
      text: 'Done.',
      steps: [
        { connector: 'web', connectorName: 'Web', tool: 'search', status: 'error', detail: 'q' },
      ],
      files: [file(2, 'New.md'), { ...file(3, 'Plan.md'), change: { from, added: 2, removed: 1 } }],
      work: workOf(
        [
          { kind: 'step', text: 'Opened a page' },
          { kind: 'answer', text: 'Buy it? You said no.' },
        ],
        3.4,
        'browser',
      ),
    }),
  );
  assert.deepEqual(
    next.audit?.map((entry) => [entry.kind, entry.text, !!entry.failed]),
    [
      ['action', 'Web: search', true],
      ['action', 'Used the browser, 1 step', false],
      ['answer', 'Buy it? You said no.', false],
      ['file', 'Made New.md', false],
      ['file', 'Changed Plan.md', false],
    ],
  );
  assert.equal(observeAudit(next, next), next);
  const messageId = next.rooms[0].messages[0].id;
  const item = {
    kind: 'task' as const,
    title: 'Pack',
    date: '2026-12-24',
    time: '',
    end: '',
    remindMinutes: null,
  };
  for (const change of [
    (s: Workspace) => proposePlan(s, id, messageId, [item]),
    (s: Workspace) => acceptPlan(s, id, messageId, new Date('2026-12-22T10:00:00Z')),
    (s: Workspace) => undoPlan(s, id, messageId),
    (s: Workspace) => deleteRoom(s, id),
  ])
    next = observeAudit(next, change(next));
  assert.deepEqual(
    next.audit?.slice(5).map((entry) => entry.text),
    ['Added to your tasks and calendar', 'You took back what was added'],
  );
  assert.deepEqual(parseWorkspace(JSON.parse(JSON.stringify(next))).audit, next.audit);
});

test('long work keeps its end, and nothing is kept when nothing is known', () => {
  assert.equal(workOf([{ kind: 'thought', text: ' ' }], 4), undefined);
  const work = workOf(
    Array.from({ length: 500 }, (_, index) => ({ kind: 'step' as const, text: `${index}` })),
    2.6,
    'computer',
  );
  assert.equal(work?.items.length, workLimits.items);
  assert.equal(work?.items.at(-1)?.text, '499');
  assert.equal(work?.seconds, 3);
  assert.deepEqual(decodeWork(work), work);
  assert.equal(decodeWork({ ...work, target: 'phone' }), undefined);
});
