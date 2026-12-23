import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from './index.js';

const agent = (id: string, extra: object = {}): core.Block => ({
  id,
  type: 'agent',
  agentId: 'mira',
  instruction: 'Summarize.',
  web: '',
  ...extra,
});
const task = (id: string, title = 'Do it'): core.Block => ({ id, type: 'task', title });
const condition = (id: string, yes: core.Block[] = [], no: core.Block[] = []): core.Block => ({
  id,
  type: 'condition',
  test: 'contains',
  value: 'urgent',
  agentId: 'mira',
  yes,
  no,
});
const change = (id: string): core.Block => ({
  id,
  type: 'change',
  connection: 'cal',
  service: 'Calendar',
  tool: 'create_event',
  args: { title: 'x' },
});
const ids = (flow: core.Block[]) => core.allBlocks(flow).map((block) => block.id);

test('the decoder takes a whole tree and refuses anything off', () => {
  const flow = [agent('a'), condition('c', [change('d')], [task('t')])];
  assert.deepEqual(core.decodeFlow(structuredClone(flow)), flow);
  assert.deepEqual(core.decodeFlow([]), []);
  const extra = { ...task('t'), run: 'rm -rf' };
  assert.deepEqual(core.decodeFlow([extra]), [task('t')], 'unknown fields are left out');
  const many = Array.from({ length: 31 }, (_, index) => task('t' + index));
  const nested = many.reduceRight<core.Block[]>(
    (inner, _, index) => [condition('c' + index, inner)],
    [],
  );
  const broken: unknown[] = [
    null,
    'steps',
    {},
    [null],
    [[]],
    [{ id: 'a', type: 'shell', command: 'ls' }],
    [task('a'), task('a')],
    [task('BAD ID')],
    [task('t', 'x'.repeat(501))],
    [{ ...task('t'), title: 7 }],
    [condition('c'), task('t')],
    [change('d'), task('t')],
    [agent('a', { web: 'always' })],
    [agent('a', { instruction: 'x'.repeat(4001) })],
    [{ ...change('d'), args: { a: 1 } }],
    [{ ...change('d'), args: JSON.parse('{"__proto__":"x"}') }],
    [{ ...change('d'), args: ['x'] }],
    [{ ...condition('c'), test: 'matches' }],
    [{ ...condition('c'), yes: undefined }],
    [condition('c', [], [condition('c')])],
    many,
    nested,
  ];
  for (const value of broken) assert.equal(core.decodeFlow(value), undefined);
  assert.equal(core.decodeFlow(many.slice(1))?.length, 30);
});

test('blocks are inserted, moved and removed without joins', () => {
  let flow = [agent('a'), task('t')];
  flow = core.insertBlock(flow, { parent: '', branch: 'yes', index: 1 }, condition('c'));
  assert.deepEqual(ids(flow), ['a', 'c', 't']);
  assert.equal(flow.length, 2, 'what followed went into the yes branch');
  assert.ok(!core.canInsert(flow, { parent: '', branch: 'yes', index: 2 }, 'task'));
  flow = core.insertBlock(flow, { parent: 'c', branch: 'no', index: 0 }, task('n'));
  assert.ok(!core.canInsert(flow, { parent: 'c', branch: 'yes', index: 0 }, 'change'));
  flow = core.insertBlock(flow, { parent: 'c', branch: 'yes', index: 1 }, change('d'));
  assert.deepEqual(ids(flow), ['a', 'c', 't', 'd', 'n']);
  assert.ok(!core.canInsert(flow, { parent: 'c', branch: 'yes', index: 2 }, 'task'));
  assert.ok(!core.canMove(flow, 'd', -1), 'a change stays at the end');
  assert.ok(!core.canMove(flow, 'a', 1), 'and so does a condition');
  assert.ok(core.decodeFlow(flow));
  assert.deepEqual(ids(core.removeBlock(flow, 'c', 'yes')), ['a', 't', 'd']);
  assert.deepEqual(ids(core.removeBlock(flow, 'c', 'no')), ['a', 'n']);
  assert.deepEqual(ids(core.removeBlock(flow, 'c')), ['a']);
  assert.deepEqual(ids(core.moveBlock([agent('a'), task('t')], 't', -1)), ['t', 'a']);
  assert.deepEqual(
    core.earlierResults(flow, 'n').map((block) => block.id),
    ['a'],
  );
});

test('references read as numbers and are stored as ids', () => {
  const numbers = new Map([
    ['a', 1],
    ['b', 2],
  ]);
  assert.equal(
    core.shownText('See {{b}} and {{gone}}', numbers),
    'See [Result 2] and [Missing result]',
  );
  assert.equal(
    core.storedText('See [Result 2] and [Result 9]', numbers),
    'See {{b}} and [Result 9]',
  );
});

test('what is missing is named per block', () => {
  const service: core.FlowService = {
    id: 'cal',
    name: 'Calendar',
    tools: [
      {
        name: 'create_event',
        title: 'Create event',
        description: '',
        readOnly: false,
        risky: false,
        inputSchema: { properties: { title: { type: 'string' } }, required: ['title'] },
      },
    ],
  };
  const agents = new Set(['mira']);
  const problem = (flow: core.Block[], id: string, services?: core.FlowService[]) =>
    core.flowProblems(flow, { agents, services }).get(id);
  assert.equal(problem([], ''), 'Add at least one block.');
  assert.equal(problem([agent('a', { agentId: 'nobody' })], 'a'), 'Pick an agent.');
  assert.match(problem([condition('c')], 'c')!, /no earlier result/);
  assert.match(problem([task('t', 'See {{a}}'), agent('a')], 't')!, /does not come before/);
  assert.equal(problem([change('d')], 'd', [service]), undefined);
  assert.equal(problem([change('d')], 'd', []), 'Calendar was removed. Pick another service.');
  assert.match(problem([{ ...change('d'), tool: 'gone' } as core.Block], 'd', [service])!, /tool/);
  assert.equal(
    problem([{ ...change('d'), args: {} } as core.Block], 'd', [service]),
    'Fill in Title.',
  );
  assert.match(
    problem([{ ...change('d'), type: 'read' } as core.Block], 'd', [service])!,
    /not available/,
    'a tool that changes cannot be used to read',
  );
});

const workspace = () =>
  core.saveAutomation(core.createWorkspace(), {
    id: 'auto',
    title: 'Morning',
    agentId: 'mira',
    instruction: 'Plan my day.',
    days: [1, 2],
    time: '08:00',
    web: true,
  });

test('a plain automation is kept as it was and turns into one agent block', () => {
  const state = workspace();
  const reread = core.parseWorkspace(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(reread.automations, state.automations);
  assert.ok(!('flow' in reread.automations![0]));
  const blocks = core.saveFlow(state, 'auto', {}).automations![0];
  assert.deepEqual(blocks.flow, [
    { id: 'first', type: 'agent', agentId: 'mira', instruction: 'Plan my day.', web: 'search' },
  ]);
  assert.equal(blocks.web, undefined);
  assert.equal(blocks.enabled, true);
});

test('unfinished blocks switch an automation off and keep it off', () => {
  let state = core.saveFlow(workspace(), 'auto', {});
  state = core.saveFlow(state, 'auto', { flow: [agent('a'), task('t', '')] });
  assert.equal(state.automations![0].enabled, false);
  assert.throws(() => core.enableAutomation(state, 'auto', true), /Finish/);
  state = core.saveFlow(state, 'auto', { flow: [agent('a'), task('t')] });
  state = core.enableAutomation(state, 'auto', true);
  assert.equal(state.automations![0].enabled, true);
  assert.throws(() => core.saveFlow(state, 'auto', { flow: [task('BAD ID')] }), /too much/);
});

test('only when run by hand has no days, and the phone keeps the blocks', () => {
  let state = core.saveFlow(workspace(), 'auto', { flow: [agent('a')], days: [] });
  const item = state.automations![0];
  assert.equal(core.nextRun(item), undefined);
  assert.deepEqual(core.dueAutomations(state, new Date(2030, 0, 1, 23)), []);
  assert.deepEqual(core.parseWorkspace(JSON.parse(JSON.stringify(state))).automations, [item]);
  state = core.saveAutomation(state, {
    id: 'auto',
    title: 'Evening',
    agentId: item.agentId,
    instruction: item.instruction,
    days: item.days,
    time: '19:00',
  });
  assert.equal(state.automations![0].title, 'Evening');
  assert.deepEqual(state.automations![0].flow, item.flow);
  const saved = JSON.parse(JSON.stringify(state));
  saved.automations[0].flow = [{ id: 'x', type: 'shell' }];
  assert.throws(() => core.parseWorkspace(saved), /flow/);
});

test('a run invites the agents of its blocks', () => {
  let state = core.saveFlow(workspace(), 'auto', {
    flow: [agent('a'), agent('b', { agentId: 'niko' })],
  });
  state = core.startAutomation(state, 'auto', { roomId: 'room', scheduled: false });
  const room = state.rooms.find((entry) => entry.id === 'room')!;
  assert.deepEqual([...room.agentIds].sort(), ['mira', 'niko']);
  assert.match(room.messages[0].text, /^1\. Mira: Summarize\./);
});

const calendar: core.FlowService = {
  id: 'cal',
  name: 'Calendar',
  tools: [
    {
      name: 'list_events',
      title: 'List events',
      description: '',
      readOnly: true,
      risky: false,
      inputSchema: { properties: { day: { type: 'string' } } },
    },
  ],
};
const context = { agentId: 'mira', agents: [{ id: 'mira', name: 'Mira' }], services: [calendar] };
const reply = (value: object) => 'Done.\n```maxelle-automation\n' + JSON.stringify(value) + '\n```';

test('an agent drafts blocks and never guesses a service or tool', () => {
  const { offer, text } = core.extractAutomation(
    reply({
      title: 'Meetings',
      days: [1],
      steps: [
        {
          id: 'e',
          type: 'read',
          service: 'cal',
          tool: 'list_events',
          args: { day: 'today', x: 1 },
        },
        {
          type: 'if',
          test: 'filled',
          then: [{ type: 'notify', text: 'Today: {{e}} {{nope}}' }],
          else: [{ type: 'change', service: 'cal', tool: 'list_events' }],
        },
      ],
    }),
    context,
  );
  assert.equal(text, 'Done.');
  assert.equal(offer!.time, '09:00');
  const [read, test] = offer!.flow!;
  assert.ok(read.type === 'read' && test.type === 'condition');
  assert.deepEqual(read.args, { day: 'today' });
  assert.ok(test.yes[0].type === 'notify');
  assert.equal(test.yes[0].text, `Today: {{${read.id}}} {{missing}}`);
  const wrong = test.no[0];
  assert.ok(wrong.type === 'change' && wrong.tool === '', 'a tool that only reads is no change');
  const unknown = core.extractAutomation(
    reply({ title: 'x', days: [], steps: [{ type: 'read', service: 'mail', tool: 'send' }] }),
    context,
  ).offer!.flow![0];
  assert.ok(unknown.type === 'read' && !unknown.connection && !unknown.tool);
});

test('a draft that does not hold is refused, and ready blocks from a model are ignored', () => {
  for (const steps of [
    [],
    'x',
    [{ type: 'shell' }],
    [
      { type: 'if', then: [] },
      { type: 'task', title: 'after' },
    ],
    Array.from({ length: 31 }, () => ({ type: 'task', title: 'x' })),
  ])
    assert.equal(
      core.extractAutomation(reply({ title: 'x', days: [1], steps }), context).invalid,
      true,
    );
  const ready = core.extractAutomation(
    reply({ title: 'x', instruction: 'y', days: [1], time: '08:00', flow: [change('d')] }),
    context,
  );
  assert.equal(ready.offer!.flow, undefined);
});

test('an offer with blocks is changed before it is added', () => {
  const made = core.extractAutomation(
    reply({ title: 'x', days: [1], steps: [{ type: 'task', title: '' }] }),
    context,
  ).offer!;
  let state = core.createRoom(core.createWorkspace(), {
    id: 'room',
    title: 'r',
    agentIds: ['mira'],
  });
  state = core.addMessage(state, 'room', {
    id: 'm',
    role: 'assistant',
    agentId: 'mira',
    text: 'ok',
  });
  state = core.proposeAutomation(state, 'room', 'm', made);
  assert.equal(core.offerReady(state, made), false);
  state = core.editOffer(state, 'room', 'm', { flow: [task('t', 'Buy milk')] });
  assert.match(state.rooms[0].messages[0].automation!.offer.instruction, /Buy milk/);
  assert.deepEqual(core.parseWorkspace(JSON.parse(JSON.stringify(state))).rooms, state.rooms);
  state = core.acceptAutomation(state, 'room', 'm');
  assert.deepEqual(state.automations![0].flow, [task('t', 'Buy milk')]);
  assert.equal(state.automations![0].enabled, true);
});
