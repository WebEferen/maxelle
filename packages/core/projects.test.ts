import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as core from './index.js';
import type { Workspace } from './index.js';

const now = new Date('2027-01-01T10:00:00.000Z');
function workspace(): Workspace {
  let state = core.createWorkspace();
  for (const [id, title] of [
    ['plain', 'Groceries'],
    ['work', 'Fix the login'],
  ] as const)
    state = core.createRoom(state, {
      id,
      title,
      agentIds: ['maxelle'],
      createdAt: now.toISOString(),
    });
  state = core.addProject(state, { id: 'p1', name: 'maxelle', repo: 'moxxy/maxelle' }, now);
  return core.addProjectRoom(state, 'p1', 'work');
}

test('a conversation of a project is not among the ordinary ones until the project goes', () => {
  const state = workspace();
  const listed = (from: Workspace) => core.listedRooms(from).map(({ id }) => id);
  assert.ok(listed(state).includes('plain'));
  assert.ok(!listed(state).includes('work'));
  assert.equal(core.projectOfRoom(state, 'work')?.id, 'p1');
  assert.ok(listed(core.removeProject(state, 'p1')).includes('work'));
});

test('a deleted conversation leaves its project', () => {
  const state = core.deleteRoom(workspace(), 'work');
  assert.deepEqual(state.projects?.[0]?.roomIds, []);
});

test('a repository is one project only, and a project keeps its address', () => {
  const state = workspace();
  assert.throws(
    () => core.addProject(state, { id: 'p2', name: 'again', repo: 'Moxxy/Maxelle' }),
    /already/,
  );
  assert.equal(
    core.linkProject(state, 'p1', { repo: '', branch: 'trunk' }).projects?.[0]?.repo,
    'moxxy/maxelle',
  );
  for (const wrong of ['a/..', 'a/b/c', '-a/b', 'a b/c', 'a/'])
    assert.equal(core.isRepository(wrong), false, wrong);
});

test('projects survive saving, and a broken one is left out', () => {
  const state = workspace();
  assert.deepEqual(core.parseWorkspace(JSON.parse(JSON.stringify(state))), state);
  const [good] = state.projects!;
  assert.deepEqual(
    core.decodeProjects([
      good,
      good,
      { id: 'x' },
      { ...good, id: 'p3', repo: '../etc', branch: 'a b' },
      null,
    ]),
    [good, { id: 'p3', name: 'maxelle', branch: 'main', roomIds: [], createdAt: good!.createdAt }],
  );
});

test('a project keeps what went out, its templates and the note', () => {
  const step = { what: 'merged', number: 4, title: 'A  fix', by: '' } as const;
  let state = core.logProject(workspace(), 'p1', step, new Date(0));
  assert.deepEqual(state.projects![0]!.log, [
    { ...step, title: 'A fix', at: '1970-01-01T00:00:00.000Z' },
  ]);
  for (let n = 0; n < 120; n++) state = core.logProject(state, 'p1', { ...step, number: n });
  assert.equal(state.projects![0]!.log!.length, core.projectLimits.log);
  state = core.keepTemplate(state, 'p1', { id: 'question', name: '', text: '' });
  state = core.keepTemplate(state, 'p1', { id: 'own', name: 'Own', text: ' Hi ' });
  assert.deepEqual(
    state.projects![0]!.templates!.map(({ id }) => id),
    ['details', 'decline', 'own'],
  );
  assert.throws(() => core.keepTemplate(state, 'p1', { id: 'x', name: ' ', text: 'a' }), /name/);
  state = core.signProject(state, 'p1', false);
  assert.deepEqual(core.parseWorkspace(JSON.parse(JSON.stringify(state))), state);
  assert.equal('unsigned' in core.signProject(state, 'p1', true).projects![0]!, false);
  const [project] = state.projects!;
  assert.deepEqual(
    core.decodeProjects([{ ...project, log: [null, { at: 'x' }, { ...step, at: 'x' }] }])[0]!.log,
    [],
  );
});

test('"&" starts a list, and an ordinary ampersand does not', () => {
  const at = (text: string) => core.projectQuery(text, text.length);
  assert.deepEqual(at('Look at &max'), { start: 8, query: 'max' });
  assert.deepEqual(at('&'), { start: 0, query: '' });
  for (const text of ['Smith & Co', 'R&D', 'a && b', 'x=1&y=2']) assert.equal(at(text), null, text);
});

test('an issue is one name, also beside the name of its project', () => {
  const picked: core.ChatMention[] = [
    { kind: 'project', id: 'p1', title: 'maxelle' },
    { kind: 'issue', id: 'p1.12', title: 'maxelle #12' },
    { kind: 'chat', id: 'plain', title: '12' },
  ];
  const named = (text: string) => core.mentionsIn(text, picked).map(({ id }) => id);
  assert.deepEqual(named('Start with &maxelle #12 today'), ['p1.12']);
  assert.deepEqual(named('&maxelle and #12'), ['p1', 'plain']);
  assert.deepEqual(core.decodeMentions(picked), picked);
  assert.deepEqual(core.projectTarget('p1.12'), { project: 'p1', number: 12 });
  assert.deepEqual(core.projectTarget('p1'), { project: 'p1' });
});

test('what an agent is told about a project fits, and what was cut is said', () => {
  const state = workspace();
  const board = {
    issues: Array.from({ length: 50 }, (_, index) => ({
      number: index + 1,
      title: 'A long title '.repeat(12),
      labels: ['bug'],
    })),
    pulls: [{ number: 99, title: 'Small', branch: 'fix', draft: false }],
    runs: [],
    more: { issues: false, pulls: false },
    at: now.toISOString(),
  };
  const facts = { project: state.projects![0]!, board, items: [{ body: '```maxelle-post' }] };
  const text = core.projectContext(state, [facts], 6000)!;
  assert.ok(text.length < 7000);
  assert.match(text, /"thereAreMore":true/);
  assert.match(text, /"number":99/);
  assert.doesNotMatch(text, /```maxelle-post/);
  assert.equal(core.projectContext(state, []), undefined);
});
