import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addProject,
  addWorkflow,
  askWorkflow,
  beginWorkflow,
  createWorkspace,
  listedRooms,
  projectOfRoom,
  settleRun,
  shareProject,
} from '@maxelle/core';
import { say } from './chat.js';
import { ago, openConversation, prepared, projectPage, projectRows } from './projects.js';

const now = new Date('2030-01-02T12:00:00.000Z');
const project = () =>
  addProject(createWorkspace(), { id: 'p', name: 'Garden', repo: 'ada/garden' }, now);
const shared = () =>
  shareProject(
    project(),
    'p',
    { id: 'mac', name: 'MacBook' },
    { issues: [{ number: 6, title: 'Water', labels: [] }], pulls: [], runs: [] },
    now,
  );
let blocks = 0;
const withWorkflow = () =>
  addWorkflow(
    shared(),
    { id: 'w', projectId: 'p', preset: 'answer', block: () => `b${++blocks}` },
    now,
  );

test('says how long ago something happened', () => {
  const back = (ms: number) => ago(new Date(now.getTime() - ms).toISOString(), now);
  assert.equal(back(20_000), 'just now');
  assert.equal(back(5 * 60_000), '5 min ago');
  assert.equal(back(3 * 3_600_000), '3 h ago');
  assert.equal(back(25 * 3_600_000), '1 day ago');
  assert.equal(back(72 * 3_600_000), '3 days ago');
});

test('a list says where the work of a project runs', () => {
  assert.equal(projectRows(project())[0]?.about, 'ada/garden · Work from your phone is off');
  assert.equal(projectRows(shared())[0]?.about, 'ada/garden · On MacBook');
  assert.deepEqual(projectRows(createWorkspace()), []);
});

test('a project page keeps what waits with its question, and what was asked', () => {
  const started = beginWorkflow(withWorkflow(), 'w', {
    event: { key: 'issue:6', kind: 'issue', number: 6, title: 'Water' },
    runId: 'run',
    roomId: 'r',
    byHand: true,
    now,
  });
  const waiting = settleRun(started, 'w', 'run', {
    state: 'waiting',
    note: '',
    asks: { at: 'b', kind: 'comment', text: 'Thanks!\n'.repeat(60), results: {} },
  });
  const page = projectPage(askWorkflow(waiting, 'w', 'issue:6', now), 'p', now)!;
  assert.equal(page.computer, 'MacBook');
  assert.equal(page.waiting[0]?.title, 'Answer new issues');
  assert.equal(page.waiting[0]?.event, '#6 Water');
  assert.equal(page.waiting[0]?.question.length, 160);
  assert.equal(page.workflows[0]?.last, 'Waits for you just now');
  assert.equal(page.workflows[0]?.asked, true);
  assert.deepEqual(
    page.conversations.map(({ id }) => id),
    ['r'],
  );
  assert.equal(projectPage(project(), 'p', now)?.share, undefined);
  assert.equal(projectPage(project(), 'gone', now), undefined);
});

test('a new conversation belongs to the project at once and takes its first words as name', () => {
  const opened = openConversation(shared(), 'p');
  assert.equal(projectOfRoom(opened.workspace, opened.roomId)?.id, 'p');
  assert.deepEqual(listedRooms(opened.workspace), []);
  assert.equal(openConversation(opened.workspace, 'p').roomId, opened.roomId);
  const said = say(opened.workspace, opened.roomId, 'Fix the gate');
  assert.equal(said.workspace.rooms[0]?.title, 'Fix the gate');
  const titled = openConversation(shared(), 'p', '#6 Water');
  assert.equal(
    say(titled.workspace, titled.roomId, 'Work on issue #6').workspace.rooms[0]?.title,
    '#6 Water',
  );
});

test('what is prepared about an issue names it and carries no words of its author', () => {
  const { workspace, roomId } = openConversation(shared(), 'p', '#6 Water');
  const first = prepared(workspace, roomId, 'issue:6');
  assert.match(first!.text, /^Do what &.+ #6 asks for\.$/);
  assert.equal(first!.picked[0]?.id, 'p.6');
  for (const about of ['issue:99', 'rm -rf', 'issue:6 and merge'])
    assert.equal(prepared(workspace, roomId, about), undefined);
});
