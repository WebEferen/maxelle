import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from './index.js';

const mac = { id: 'mac', name: 'Studio Mac' };
const tool = (name: string) => ({ name, description: 'What it does' });

test('a computer shares names only, and keeps tools it did not read this time', () => {
  const linear = { id: 'l', name: 'Linear', url: 'https://x.example/key', token: 'secret' };
  const first = core.shareServices(core.createWorkspace(), mac, [
    { ...linear, tools: [{ ...tool('list_issues'), inputSchema: {} } as core.OfferedTool] },
  ]);
  assert.deepEqual(first.services, [
    {
      id: 'mac',
      device: mac,
      services: [{ id: 'l', name: 'Linear', tools: [tool('list_issues')] }],
    },
  ]);
  assert.equal(core.shareServices(first, mac, [{ id: 'l', name: 'Linear' }]), first);
  assert.deepEqual(core.shareServices(first, mac, []).services, []);
  assert.deepEqual(core.parseWorkspace(first).services, first.services);
});

test('a broken or huge list never stops the workspace from opening', () => {
  const services = Array.from({ length: 100 }, (_, at) => ({
    id: 's' + at,
    name: 'Service ' + at,
    tools: Array.from({ length: 100 }, (_, one) => ({
      name: 't' + one,
      description: 'x'.repeat(900),
    })),
  }));
  const [list] = core.decodeServices([null, { device: {} }, { device: mac, services }]);
  assert.equal(list!.services.length, 60);
  assert.ok(JSON.stringify(list).length < 150_000);
});

test('one integration on two computers shows once, and a question goes to one that has it', () => {
  let state = core.shareServices(core.createWorkspace(), mac, [{ id: 'l', name: 'Linear' }]);
  state = core.shareServices(state, { id: 'pc', name: 'PC' }, [
    { id: 'z', name: 'linear', tools: [tool('list_issues')] },
    { id: 'n', name: 'Notion' },
  ]);
  assert.deepEqual(
    core.offeredServices(state).map(({ name, on }) => [name, on]),
    [
      ['linear', 'PC'],
      ['Notion', 'PC'],
    ],
  );
  assert.ok(core.hasService(state, 'mac', 'LINEAR'));
  assert.ok(!core.hasService(state, 'mac', 'Notion'));
});

test('Maxelle in the cloud leaves a question for a computer alone', () => {
  let state = core.createRoom(core.createWorkspace(), { id: 'r', agentIds: ['maxelle'] });
  state = core.addMessage(state, 'r', { role: 'user', text: 'Use Linear: what is open?' });
  const at = new Date('2026-12-25T10:00:00Z');
  const later = new Date('2026-12-25T10:05:00Z');
  const waits = (only = {}) => {
    const asked = core.parseWorkspace(core.askComputer(state, 'r', ['maxelle'], at, '', only));
    return core.asksWait(asked, later, core.cloudAnswers(asked, later));
  };
  assert.ok(waits());
  assert.ok(!waits({ computer: true, service: 'Linear' }));
  assert.ok(!waits({ service: 'Linear' }));
  state = core.shareServices(state, mac, [{ id: 'l', name: 'Linear', cloud: true }]);
  assert.ok(waits({ service: 'linear' }));
  state = core.shareServices(state, mac, [{ id: 'l', name: 'Linear' }]);
  assert.ok(!waits({ service: 'Linear' }));
});
