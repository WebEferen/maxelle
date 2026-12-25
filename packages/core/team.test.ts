import assert from 'node:assert/strict';
import test from 'node:test';
import { addMessage, createRoom, createWorkspace, parseWorkspace } from './index.js';
import {
  askTeamStop,
  callTeam,
  endTeam,
  extractTeam,
  finishPart,
  goOnTeam,
  interruptTeams,
  nextTeamTurn,
  pauseTeam,
  startPart,
  teamOf,
  teamReplies,
  teamStopAsked,
  teamTurnMessage,
  type CallOptions,
} from './team.js';
import type { Workspace } from './types.js';

const block = (...lines: string[]) =>
  extractTeam(['Plan.', '```maxelle-team', ...lines, '```'].join('\n')).call;
const lead = (heard = 'one', more: Partial<CallOptions> = {}): CallOptions => ({
  agentId: 'maxelle',
  id: 'run',
  heard,
  by: 'mac',
  ...more,
});
const said = (state: Workspace, id: string, text = 'Compare the offers together') =>
  addMessage(state, 'room', { id, role: 'user', text });
const asked = () =>
  said(
    createRoom(createWorkspace(), { id: 'room', title: 'Offers', agentIds: ['maxelle'] }),
    'one',
  );
const started = () =>
  callTeam(asked(), 'room', block('ask: Mira | Prices', 'ask: Niko | Terms'), lead());
const room = (state: Workspace) => state.rooms[0]!;
const next = (state: Workspace) => {
  const turn = nextTeamTurn(room(state));
  if (typeof turn !== 'object') return turn;
  if ('lead' in turn) return turn.lead + ':';
  return turn.parts.map((part) => `${part.agentId}:${part.text}`).join(', ');
};

test('the block is read and taken out of the reply', () => {
  assert.deepEqual(
    extractTeam('I split it.\n```maxelle-team\n- ask: @Mira | Prices  of all\nnonsense\n```'),
    { text: 'I split it.', call: { asks: [{ name: 'Mira', text: 'Prices of all' }], end: false } },
  );
  assert.deepEqual(extractTeam('Plain.'), { text: 'Plain.' });
  assert.equal(block('end')!.end, true);
});

test('the parts come one after another, then the lead', () => {
  let state = started();
  assert.deepEqual(room(state).agentIds, ['maxelle', 'mira', 'niko']);
  assert.equal(next(state), 'mira:Prices');
  state = finishPart(startPart(state, 'room', 1), 'room', 1);
  assert.equal(next(state), 'niko:Terms');
  state = finishPart(state, 'room', 2);
  assert.equal(next(state), 'maxelle:');
  state = callTeam(state, 'room', block('ask: Mira | Check the total'), lead());
  assert.equal(next(state), 'mira:Check the total');
  state = finishPart(state, 'room', 3);
  state = callTeam(state, 'room', undefined, lead());
  assert.equal(teamOf(state, 'room')!.state, 'done');
  assert.equal(next(state), undefined);
  assert.deepEqual(
    parseWorkspace(JSON.parse(JSON.stringify(state))).rooms[0]!.team,
    teamOf(state, 'room'),
  );
});

test('words of the person come before the next part', () => {
  let state = said(started(), 'two', 'Only the cheapest');
  assert.equal(next(state), 'maxelle:');
  const same = callTeam(state, 'room', undefined, lead('two'));
  assert.equal(next(same), 'mira:Prices');
  state = callTeam(state, 'room', block('ask: Niko | The cheapest'), lead('two'));
  assert.equal(next(state), 'niko:The cheapest');
  assert.equal(teamOf(callTeam(same, 'room', block('end'), lead('two')), 'room')!.state, 'done');
});

test('a role after the name and a block written twice do no harm', () => {
  const state = callTeam(
    asked(),
    'room',
    block('ask: Mira, Work | Prices', 'ask: Niko (Home) | Terms', 'ask: Mira, Work | Prices'),
    lead(),
  );
  assert.deepEqual(
    teamOf(state, 'room')!.parts.map(({ agentId, text }) => [agentId, text]),
    [
      ['mira', 'Prices'],
      ['niko', 'Terms'],
    ],
  );
});

test('only the lead moves the work, and unknown names start nothing', () => {
  const state = started();
  const other = callTeam(
    state,
    'room',
    block('ask: Maxelle | Rest'),
    lead('one', { agentId: 'mira' }),
  );
  assert.equal(other, state);
  assert.equal(
    teamOf(callTeam(asked(), 'room', block('ask: Zed | Go'), lead()), 'room'),
    undefined,
  );
  assert.equal(
    teamOf(
      callTeam(asked(), 'room', block('ask: Mira | Go'), lead('one', { among: ['niko'] })),
      'room',
    ),
    undefined,
  );
});

test('a new company waits for a yes and nobody joins before it', () => {
  let state = callTeam(
    asked(),
    'room',
    block('ask: Mira | Prices'),
    lead('one', { needYes: (ids) => ids.includes('mira') }),
  );
  assert.equal(teamOf(state, 'room')!.state, 'asked');
  assert.deepEqual(room(state).agentIds, ['maxelle']);
  assert.equal(next(state), undefined);
  state = goOnTeam(state, 'room');
  assert.deepEqual(room(state).agentIds, ['maxelle', 'mira']);
  assert.equal(next(state), 'mira:Prices');
});

test('only work that never ends is stopped, and going on gives as much again', () => {
  let state = started();
  state = {
    ...state,
    rooms: [{ ...room(state), team: { ...teamOf(state, 'room')!, replies: teamReplies } }],
  };
  assert.equal(next(state), 'limit');
  state = goOnTeam(pauseTeam(state, 'room', 'Limit'), 'room');
  assert.equal(teamOf(state, 'room')!.limit, 2 * teamReplies);
  assert.equal(teamOf(state, 'room')!.note, undefined);
  assert.equal(next(state), 'mira:Prices');
});

test('a pause, a restart and a stop from elsewhere keep what is left', () => {
  const doing = startPart(started(), 'room', 1);
  assert.equal(teamOf(interruptTeams(doing, 'other'), 'room')!.state, 'working');
  const closed = interruptTeams(doing, 'mac');
  assert.equal(teamOf(closed, 'room')!.state, 'paused');
  assert.equal(teamOf(closed, 'room')!.parts[0]!.state, 'todo');
  assert.equal(teamStopAsked(room(askTeamStop(doing, 'room'))), true);
  const again = goOnTeam(pauseTeam(askTeamStop(doing, 'room'), 'room'), 'room');
  assert.equal(teamStopAsked(room(again)), false);
  assert.deepEqual(teamOf(endTeam(closed, 'room'), 'room')!.parts, []);
});

const parts = (state: Workspace, going: number[] = [], most = 3) => {
  const turn = nextTeamTurn(room(state), new Set(going), most);
  return typeof turn === 'object' && 'parts' in turn ? turn.parts.map(({ id }) => id) : turn;
};

test('parts that wait for nothing go together, the others after what they need', () => {
  let state = callTeam(
    asked(),
    'room',
    block('ask: Mira | Prices', 'ask: Niko | Terms', 'then: Mira | Compare', 'ask: Niko | Dates'),
    lead(),
  );
  assert.deepEqual(parts(state), [1, 2]);
  assert.deepEqual(parts(state, [1, 2]), []);
  assert.deepEqual(parts(state, [], 1), [1]);
  state = finishPart(state, 'room', 2);
  assert.deepEqual(parts(state, [1]), [4]);
  state = finishPart(state, 'room', 1);
  assert.deepEqual(parts(state), [3, 4]);
  // The lead and the words of the person wait for what is being written.
  assert.deepEqual(parts(said(state, 'two'), [4]), []);
  assert.deepEqual(parts(said(state, 'two')), { lead: 'maxelle' });
});

test('an agent asks another one in the middle of its part and finishes with the answer', () => {
  const ask = block('ask: Niko | What is the rent?');
  let state = callTeam(asked(), 'room', block('ask: Mira | Prices', 'then: Niko | Sum up'), lead());
  state = finishPart(state, 'room', 1, ask, ['niko']);
  assert.deepEqual(parts(state), [3]);
  const question = teamOf(state, 'room')!.parts.find(({ id }) => id === 3)!;
  assert.match(teamTurnMessage(state, question), /^Mira asks you.*What is the rent\?$/);
  assert.deepEqual(
    parseWorkspace(JSON.parse(JSON.stringify(state))).rooms[0]!.team,
    teamOf(state, 'room'),
  );
  state = finishPart(state, 'room', 3);
  assert.deepEqual(parts(state), [4]);
  const end = teamOf(state, 'room')!.parts.find(({ id }) => id === 4)!;
  assert.equal(end.agentId, 'mira');
  assert.match(teamTurnMessage(state, end), /answered above\. Finish your part now: Prices$/);
  state = finishPart(state, 'room', 4);
  assert.deepEqual(parts(state), [2]);
});

test('questions do not go on forever, and nobody outside is asked', () => {
  const state = callTeam(asked(), 'room', block('ask: Mira | Prices'), lead());
  assert.equal(
    teamOf(finishPart(state, 'room', 1, block('ask: Niko | Why?'), []), 'room')!.parts.length,
    1,
  );
  let next = state;
  const names = ['Niko', 'Mira'];
  for (let count = 0; ; count++) {
    const ready = parts(next);
    if (!Array.isArray(ready)) break;
    const [id] = ready;
    assert.ok(count < 40, 'It never ends.');
    const by = teamOf(next, 'room')!.parts.find((part) => part.id === id)!.agentId;
    const other = by === 'mira' ? names[0] : names[1];
    next = finishPart(next, 'room', id, block(`ask: ${other} | And?`));
  }
  assert.deepEqual(parts(next), { lead: 'maxelle' });
});
