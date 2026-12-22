import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from './index.js';

const block = (value: unknown) =>
  'I will look.\n```maxelle-control\n' + JSON.stringify(value) + '\n```';

test('a task is offered only for what the person switched on', () => {
  let state = core.createWorkspace();
  assert.deepEqual(core.controlTargets(state), ['browser']);
  state = core.setConsent(state, { browserControl: false, computerControl: true });
  assert.deepEqual(core.controlTargets(state), ['computer']);
  const browser = block({ target: 'browser', task: 'Find a train' });
  assert.deepEqual(core.extractControl(browser, ['computer']), { text: 'I will look.' });
  assert.deepEqual(core.extractControl(browser, ['browser']).control, {
    target: 'browser',
    task: 'Find a train',
  });
  assert.deepEqual(core.extractControl('```maxelle-control\n{oops', ['browser']), { text: '' });
  assert.deepEqual(core.controlTargets(core.parseWorkspace(structuredClone(state))), ['computer']);
});

test('a task is answered once and survives saving', () => {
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
  state = core.askControl(state, 'r', 'm', { target: 'browser', task: 'Find a train' });
  state = core.parseWorkspace(structuredClone(state));
  assert.equal(state.rooms[0].messages[0].control?.state, 'asked');
  state = core.answerControl(state, 'r', 'm', 'allowed');
  assert.throws(() => core.answerControl(state, 'r', 'm', 'allowed'), /already/);
});

test('only an explicit beginning starts a task directly', () => {
  assert.deepEqual(core.directControl('Use the browser: find a train'), {
    target: 'browser',
    task: 'find a train',
  });
  assert.equal(core.directControl('use this computer: open Notes')?.target, 'computer');
  assert.equal(core.directControl('Could you use the browser: maybe'), undefined);
  assert.equal(core.directControl('Use the browser:  '), undefined);
});
