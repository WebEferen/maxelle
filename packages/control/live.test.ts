import assert from 'node:assert/strict';
import test from 'node:test';
import type { Frame, Input } from '../cloud-computer/protocol.js';
import {
  createLiveSession,
  liveIdleMs,
  localFirstMs,
  type FromPhone,
  type LiveEnd,
  type LiveTarget,
  type ToPhone,
} from './live.js';

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup() {
  let now = 1_000_000;
  let message!: (message: FromPhone) => void;
  let closed!: () => void;
  let draw!: (picture: Omit<Frame, 'n'>) => void;
  let target: LiveTarget | undefined = { role: 'link', name: 'Next', app: 'Safari' };
  const done: Input[] = [];
  const sent: ToPhone[] = [];
  const frames: number[] = [];
  const signs: unknown[] = [];
  const ends: LiveEnd[] = [];
  let released = 0;
  const session = createLiveSession({
    phone: 'My phone',
    now: () => now,
    link: {
      listen: (on, off) => ([message, closed] = [on, off]),
      send: (value) => sent.push(value),
      frame: (frame) => frames.push(frame.n),
      close: () => {},
    },
    surface: {
      film: (_width, frame) => ((draw = frame), () => (draw = () => {})),
      at: async () => target,
      focused: async () => target,
      input: async (input) => void done.push(input),
      release: async () => void released++,
    },
    sign: (state) => signs.push(state),
    ended: (why) => ends.push(why),
  });
  const say = async (value: FromPhone) => {
    message(value);
    await settle();
    await settle();
  };
  const input = (value: Input) => say({ t: 'input', input: value });
  const tap = async () => {
    await input({ kind: 'down', x: 0.5, y: 0.5 });
    await input({ kind: 'up', x: 0.5, y: 0.5 });
  };
  const enter = () =>
    input({
      kind: 'key',
      down: true,
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      modifiers: 0,
      text: '\r',
    });
  const question = () => sent.findLast((entry) => entry.t === 'ask');
  return {
    session,
    say,
    input,
    tap,
    enter,
    question,
    done,
    frames,
    signs,
    ends,
    released: () => released,
    on: (next: LiveTarget | undefined) => (target = next),
    pass: (ms: number) => void (now += ms),
    draw: () => draw({ width: 1, height: 1, jpeg: new Uint8Array(1) }),
    close: () => closed(),
  };
}

test('watching shows a sign and changes nothing until the phone takes over', async () => {
  const s = setup();
  assert.deepEqual(s.signs, [{ phone: 'My phone', controlling: false }]);
  await s.say({ t: 'watch', width: 640 });
  for (let n = 0; n < 5; n++) s.draw();
  assert.deepEqual(s.frames, [1, 2, 3]);
  await s.say({ t: 'ack', n: 1 });
  s.draw();
  assert.deepEqual(s.frames, [1, 2, 3, 4]);
  await s.tap();
  assert.equal(s.done.length, 0);
  await s.say({ t: 'take' });
  await s.tap();
  assert.deepEqual(
    s.done.map(({ kind }) => kind),
    ['down', 'up'],
  );
  assert.deepEqual(s.signs.at(-1), { phone: 'My phone', controlling: true });
  await s.session.stop();
  assert.equal(s.signs.at(-1), null);
});

test('buying, sending and deleting ask first, and only for what was asked about', async () => {
  const s = setup();
  await s.say({ t: 'take' });
  s.on({ role: 'button', name: 'Buy now', app: 'Safari' });
  await s.tap();
  const first = s.question()!;
  assert.match(JSON.stringify(first), /Buy now/);
  assert.equal(s.done.length, 0);
  await s.say({ t: 'answer', id: 99, yes: true });
  assert.equal(s.done.length, 0);
  await s.say({ t: 'answer', id: first.id, yes: true });
  assert.deepEqual(
    s.done.splice(0).map(({ kind }) => kind),
    ['down', 'up'],
  );
  await s.say({ t: 'answer', id: first.id, yes: true });
  assert.equal(s.done.length, 0);

  await s.tap();
  s.on({ role: 'button', name: 'Delete all', app: 'Safari' });
  await s.say({ t: 'answer', id: s.question()!.id, yes: true });
  assert.equal(s.done.length, 0);
  await s.tap();
  await s.say({ t: 'answer', id: s.question()!.id, yes: false });
  assert.equal(s.done.length, 0);

  for (const target of [
    { role: 'textbox', name: 'Reply', app: 'Slack' },
    { role: 'textbox', name: 'Comment', app: 'Safari', sends: true },
    { role: 'button', name: 'Send', app: 'Mail' },
  ]) {
    s.on(target);
    const before = s.question()!.id;
    await s.enter();
    assert.ok(s.question()!.id > before, target.app);
    await s.say({ t: 'answer', id: s.question()!.id, yes: false });
  }
  assert.equal(s.done.length, 0);
  s.on({ role: 'textbox', name: 'Search', app: 'Safari' });
  await s.enter();
  assert.equal(s.done.length, 1);
  await s.session.stop();
});

test('a drag never ends on something lasting, and a held button is let go', async () => {
  const s = setup();
  await s.say({ t: 'take' });
  await s.input({ kind: 'down', x: 0.1, y: 0.1 });
  s.on({ role: 'button', name: 'Delete', app: 'Mail' });
  await s.input({ kind: 'up', x: 0.9, y: 0.9 });
  assert.deepEqual(s.done.splice(0).at(-1), { kind: 'up', x: 0.1, y: 0.1 });
  s.on({ role: 'link', name: 'Next', app: 'Safari' });
  await s.input({ kind: 'down', x: 0.2, y: 0.2 });
  s.session.localInput();
  await settle();
  assert.deepEqual(s.done.at(-1), { kind: 'up', x: 0.2, y: 0.2 });
  await s.session.stop();
});

test('typing into a password field passes on and is hidden before an agent looks', async () => {
  const s = setup();
  await s.say({ t: 'take' });
  s.on({ role: 'password', name: 'Password', app: 'Safari' });
  await s.input({ kind: 'text', text: 'hunter2' });
  assert.equal(s.done.length, 1);
  assert.doesNotMatch(JSON.stringify(s.signs), /hunter2/);
  await s.say({ t: 'give' });
  assert.equal(s.released(), 1);
  await s.session.stop();
});

test('the person at the computer goes first', async () => {
  const s = setup();
  await s.say({ t: 'take' });
  s.on({ role: 'button', name: 'Send', app: 'Mail' });
  await s.tap();
  const asked = s.question()!;
  s.session.localInput();
  await s.say({ t: 'answer', id: asked.id, yes: true });
  await s.say({ t: 'take' });
  await s.tap();
  assert.equal(s.done.length, 0);
  assert.deepEqual(s.signs.at(-1), { phone: 'My phone', controlling: false });
  s.pass(localFirstMs);
  await s.say({ t: 'take' });
  assert.deepEqual(s.signs.at(-1), { phone: 'My phone', controlling: true });
  await s.session.stop();
});

test('it ends on stop, lock, removal, a lost line and without use', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  for (const why of ['stopped', 'locked', 'removed', 'gone', 'idle'] as const) {
    const s = setup();
    await s.say({ t: 'watch', width: 640 });
    if (why === 'stopped') await s.session.stop();
    if (why === 'locked') await s.session.locked();
    if (why === 'removed') await s.session.removed();
    if (why === 'gone') s.close();
    if (why === 'idle') {
      s.pass(liveIdleMs);
      t.mock.timers.tick(10_000);
    }
    await settle();
    await settle();
    assert.deepEqual(s.ends, [why]);
    assert.equal(s.signs.at(-1), null);
    await s.say({ t: 'take' });
    await s.tap();
    s.draw();
    assert.equal(s.done.length, 0);
    assert.equal(s.frames.length, 0);
  }
});
