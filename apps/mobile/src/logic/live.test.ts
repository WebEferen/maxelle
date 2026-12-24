import assert from 'node:assert/strict';
import test from 'node:test';
import type { Input, ViewerEvents } from '../../../../packages/cloud-computer/protocol.js';
import { createLiveView, liveIdleMs } from './live.js';

function setup() {
  let now = 0;
  const asked: string[] = [];
  const done: string[] = [];
  const inputs: Input[] = [];
  let events!: ViewerEvents;
  const live = createLiveView({
    now: () => now,
    requests: async () => [],
    async computer(step) {
      asked.push(step);
      return step === 'token' ? { url: 'https://box', token: 't' } : { state: 'on' };
    },
    connect(_url, _token, given) {
      events = given;
      return {
        ready: Promise.resolve(),
        watch: () => done.push('watch'),
        take: () => done.push('take'),
        give: () => done.push('give'),
        input: (input) => inputs.push(input),
        answer: (id, yes) => done.push(`answer ${id} ${yes}`),
        close: () => done.push('close'),
      };
    },
  });
  return {
    live,
    asked,
    done,
    inputs,
    events: () => events,
    pass: (ms: number) => void (now += ms),
  };
}

test('watching sends nothing, and input goes only while this phone is in control', async () => {
  const s = setup();
  await s.live.open(640);
  assert.deepEqual(s.asked, ['start', 'token']);
  assert.equal(s.live.state.phase, 'on');
  s.live.tap(0.5, 0.5);
  s.live.type('secret');
  assert.equal(s.inputs.length, 0);
  s.events().control(true, false);
  s.live.tap(0.5, 0.5);
  assert.equal(s.inputs.length, 0);
  s.events().control(true, true);
  s.live.tap(0.25, 0.75);
  s.live.press('Enter');
  assert.deepEqual(
    s.inputs.map((input) => input.kind),
    ['down', 'up', 'key', 'key'],
  );
  s.events().frame({ n: 1, width: 2, height: 1, jpeg: new Uint8Array([255, 216]) });
  assert.equal(s.live.state.picture?.uri, 'data:image/jpeg;base64,/9g=');
  s.live.close();
  assert.deepEqual(s.done, ['watch', 'give', 'close']);
  assert.equal(s.live.state.picture, undefined);
  s.live.tap(0.1, 0.1);
  assert.equal(s.inputs.length, 4);
});

test('it ends without a touch, and a late frame or a late start changes nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const s = setup();
  await s.live.open(640);
  const old = s.events();
  s.pass(liveIdleMs);
  t.mock.timers.tick(60_000);
  assert.equal(s.live.state.phase, 'closed');
  assert.match(s.live.state.note, /without a touch/);
  old.frame({ n: 2, width: 2, height: 1, jpeg: new Uint8Array([1]) });
  assert.equal(s.live.state.picture, undefined);

  const opening = s.live.open(640);
  s.live.close();
  await opening;
  assert.equal(s.live.state.phase, 'closed');
});

test('a step that stays waits for a yes, and anything else done drops the question', async () => {
  const s = setup();
  await s.live.open(640);
  s.events().control(true, true);
  s.events().ask!(1, 'Click "Send"?');
  assert.equal(s.live.state.ask?.id, 1);
  s.live.answer(true);
  s.live.answer(true);
  assert.equal(s.live.state.ask, undefined);
  s.events().ask!(2, 'Click "Buy"?');
  s.live.tap(0.1, 0.1);
  assert.equal(s.live.state.ask, undefined);
  s.live.answer(true);
  s.events().ask!(3, 'Click "Pay"?');
  s.events().control(false, false);
  assert.equal(s.live.state.ask, undefined);
  assert.deepEqual(
    s.done.filter((line) => line.startsWith('answer')),
    ['answer 1 true'],
  );
  s.live.close();
});
