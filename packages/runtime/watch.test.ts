import assert from 'node:assert/strict';
import test from 'node:test';
import { liveViewKey, type ApprovalKey, type LiveScope } from '../core/index.js';
import { createWatchView } from '../../apps/mobile/src/logic/watch.js';
import type { Hands } from '../control/hands.js';
import type { LiveSurface, LiveTarget } from '../control/live.js';
import type { Input } from '../cloud-computer/protocol.js';
import { openWire, type LiveParcel, type VideoFrame } from '../sync/live-wire.js';
import { createWatch, jpegSize } from './watch.js';

/** The start of a JPEG of this size, and something that tells two pictures apart. */
const jpeg = (width: number, height: number, mark: string, fill = 0) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8]),
    Buffer.from([height >> 8, height & 255, width >> 8, width & 255, 3]),
    Buffer.from(mark),
    Buffer.alloc(fill, 7),
  ]);
const until = async (check: () => boolean, what: string) => {
  for (const end = Date.now() + 3000; !check(); await new Promise((next) => setTimeout(next, 5)))
    if (Date.now() > end) assert.fail(what);
};
const key: ApprovalKey = { computer: { id: 'mac', name: 'Studio' }, secret: 'ab'.repeat(32) };

function setup(
  allowed: LiveScope[] = ['window', 'screen'],
  control = false,
  video?: LiveSurface['video'],
) {
  const passed: LiveParcel[] = [];
  const ears = new Set<(parcel: unknown) => void>();
  let connected = true;
  let shot = () => jpeg(1280, 800, 'one').toString('base64');
  const asked: number[] = [];
  const held: boolean[] = [];
  const done: Input[] = [];
  let target: LiveTarget = { role: 'textbox', name: 'Note', app: 'Notes' };
  let touch = () => {};
  const hands: Hands = {
    begin: async (touched) => void (touch = touched),
    at: async () => target,
    focused: async () => target,
    input: async (input) => {
      if (target.app === 'Passwords')
        throw new Error('Passwords can be used only at the computer.');
      done.push(input);
    },
    release: async () => {},
  };
  const carry = (parcel: object) => JSON.parse(JSON.stringify(parcel)) as LiveParcel;
  const watch = createWatch({
    device: () => 'mac',
    every: 5,
    send: (parcel) => {
      passed.push(parcel);
      if (connected) ears.forEach((ear) => ear(carry(parcel)));
    },
    hold: (on) => void held.push(on),
    hands: { window: hands, screen: hands },
    ...(video ? { video } : {}),
    shots: {
      window: async () => {
        throw new Error('No page is open.');
      },
      screen: async (width) => {
        asked.push(width);
        return shot();
      },
    },
  });
  watch.phones({
    async watcher(computer, request) {
      const { scope, nonce } = request as { scope: LiveScope; nonce: string };
      if (!allowed.includes(scope)) return undefined;
      return {
        phone: { id: 'p', name: 'My phone' },
        scope,
        control,
        key: await liveViewKey(key.secret, computer, nonce),
      };
    },
  });
  let count = 0;
  const view = createWatchView({
    pair: async (id) => (id === 'mac' ? key : undefined),
    device: async () => 'phone',
    nonce: () => 'n' + ++count,
    send(parcel) {
      passed.push(parcel);
      if (connected) watch.hear(carry(parcel));
      return connected;
    },
    hear(ear) {
      ears.add(ear);
      return () => void ears.delete(ear);
    },
  });
  return {
    watch,
    view,
    passed,
    asked,
    ears,
    draw: (next: () => string) => (shot = next),
    cut: () => (connected = false),
    held,
    done,
    on: (next: LiveTarget) => (target = next),
    touch: () => touch(),
  };
}

test('a phone sees the screen, sealed, and the computer knows who is watching', async (t) => {
  const s = setup();
  t.after(() => s.view.close());
  await s.view.open('mac', 'screen', 1000);
  await until(() => !!s.view.state.picture, 'No picture came.');
  assert.deepEqual([s.view.state.phase, s.asked[0]], ['on', 1000]);
  assert.deepEqual([s.view.state.picture!.width, s.view.state.picture!.height], [1280, 800]);
  assert.deepEqual(s.watch.view(), {
    id: 'p',
    name: 'My phone',
    scope: 'screen',
    controlling: false,
  });
  // A screen that stands still sends nothing more.
  const frames = () => s.passed.filter(({ from, sealed }) => from === 'mac' && sealed).length;
  const still = frames();
  await new Promise((next) => setTimeout(next, 60));
  assert.equal(frames(), still);
  const { uri } = s.view.state.picture!;
  s.draw(() => jpeg(1280, 800, 'two').toString('base64'));
  await until(() => s.view.state.picture?.uri !== uri, 'The change was not shown.');
  // The service sees only who talks to whom.
  const open = s.passed.filter(({ sealed }) => !sealed);
  assert.deepEqual(
    open.map((parcel) => Object.keys(parcel).sort()),
    [['from', 'hello', 'id', 'to']],
  );
  assert.ok(!JSON.stringify(s.passed).includes(key.secret));
  s.view.close();
  await until(() => !s.watch.view(), 'The computer still thinks it is watched.');
});

test('a repeated or foreign parcel opens and draws nothing', async (t) => {
  const s = setup();
  t.after(() => s.view.close());
  await s.view.open('mac', 'screen', 1000);
  await until(() => !!s.view.state.picture, 'No picture came.');
  const shown = s.passed.findLast(({ from, sealed }) => from === 'mac' && sealed)!;
  const said = s.passed.findLast(({ from, sealed }) => from === 'phone' && sealed)!;
  const before = s.view.state;
  for (const parcel of [
    shown,
    { ...shown, c: 99 },
    { ...said, to: 'phone', from: 'mac', c: 99 },
    { ...shown, sealed: 'x' },
    { ...shown, c: undefined, sealed: undefined, refused: 'stopped' },
  ])
    s.ears.forEach((ear) => ear(parcel));
  await new Promise((next) => setTimeout(next, 30));
  assert.equal(s.view.state, before);
  s.watch.hear({ to: 'mac', from: 'x', id: 'other', hello: { nonce: 'n1' } });
  await new Promise((next) => setTimeout(next, 30));
  assert.equal(s.watch.view()?.id, 'p');
});

test('what is not allowed, not paired or not answered says what to do', async () => {
  const s = setup(['window']);
  await s.view.open('mac', 'screen', 1000);
  await until(() => s.view.state.phase === 'closed', 'It was not refused.');
  assert.match(s.view.state.note, /Turn it on there in Settings/);
  await s.view.open('other', 'screen', 1000);
  assert.match(s.view.state.note, /not added on that computer/);
  await s.view.open('mac', 'window', 1000);
  await until(() => !!s.view.state.note, 'The reason did not arrive.');
  assert.deepEqual([s.view.state.phase, s.view.state.note], ['on', 'No page is open.']);
  s.view.close();
  s.cut();
  await s.view.open('mac', 'window', 1000);
  assert.match(s.view.state.note, /not connected/);
});

test('stopping at the computer ends the view and keeps the phone out for a while', async () => {
  const s = setup();
  await s.view.open('mac', 'screen', 1000);
  await until(() => !!s.view.state.picture, 'No picture came.');
  await s.watch.stop();
  await until(() => s.view.state.phase === 'closed', 'The phone still watches.');
  assert.equal(s.view.state.picture, undefined);
  await s.view.open('mac', 'screen', 1000);
  await until(() => s.view.state.phase === 'closed', 'The phone came straight back.');
  assert.match(s.view.state.note, /stopped this view/);
});

test('a picture too large for the channel is asked for again, smaller', async (t) => {
  const s = setup();
  t.after(() => s.view.close());
  s.draw(() => jpeg(800, 500, 'big', s.asked.at(-1)! > 700 ? 300_000 : 1000).toString('base64'));
  await s.view.open('mac', 'screen', 1200);
  await until(() => !!s.view.state.picture, 'No picture came.');
  assert.deepEqual(s.asked.slice(0, 3), [1200, 900, 675]);
  assert.ok(Math.max(...s.passed.map((parcel) => JSON.stringify(parcel).length)) < 256_000);
});

test('a phone takes over, uses what it sees, and hands back', async (t) => {
  const s = setup(['screen'], true);
  t.after(() => s.view.close());
  await s.view.open('mac', 'screen', 1000);
  await until(() => s.view.state.may, 'The phone may not take over.');
  s.view.tap(0.8, 0.8);
  s.view.take();
  await until(() => s.view.state.mine, 'It did not take over.');
  assert.deepEqual([s.done, s.held.at(-1), s.watch.view()?.controlling], [[], true, true]);

  s.view.tap(0.1, 0.2);
  s.view.tap(0.1, 0.2);
  s.view.type('Hello\nthere');
  await until(() => s.done.length === 5, 'Not everything arrived.');
  assert.deepEqual(
    s.done.map((input) =>
      input.kind === 'text' ? input.text : 'count' in input ? [input.kind, input.count] : '',
    ),
    [['down', 1], ['up', 1], ['down', 2], ['up', 2], 'Hello there'],
  );
  assert.ok(!JSON.stringify(s.passed).includes('there'));

  s.on({ role: 'button', name: 'Send', app: 'Mail' });
  s.view.tap(0.5, 0.5);
  await until(() => !!s.view.state.ask, 'Sending was not asked about.');
  assert.equal(s.done.length, 5);
  s.view.answer(true);
  await until(() => s.done.length === 7, 'The yes did not go through.');

  s.on({ role: 'button', name: 'Copy', app: 'Passwords' });
  s.view.tap(0.5, 0.5);
  await until(() => /only at the computer/.test(s.view.state.told), 'It did not say why.');
  assert.equal(s.done.length, 7);

  s.touch();
  await until(
    () => /using the computer now/.test(s.view.state.told),
    'The person at the computer does not go first.',
  );
  assert.equal(s.view.state.mine, false);
  assert.equal(s.held.at(-1), false);
});

test('nothing is lost when a later message is opened sooner', async () => {
  const phone = await openWire('ab'.repeat(32), 'n1', 'phone');
  const computer = await openWire('ab'.repeat(32), 'n1', 'computer');
  const { subtle } = globalThis.crypto;
  const decrypt = subtle.decrypt;
  let calls = 0;
  subtle.decrypt = async function (...args: Parameters<SubtleCrypto['decrypt']>) {
    await new Promise((next) => setTimeout(next, 30 - 10 * calls++));
    return decrypt.apply(subtle, args);
  };
  try {
    const sent = [];
    for (const word of ['a', 'b', 'c'])
      sent.push({ to: 'mac', from: 'p', id: 'n1', ...(await phone.say({ word })) });
    const heard = await Promise.all(sent.map((parcel) => computer.open(parcel)));
    assert.deepEqual(heard, [
      { message: { word: 'a' } },
      { message: { word: 'b' } },
      { message: { word: 'c' } },
    ]);
    assert.equal(await computer.open(sent[0]!), undefined);
  } finally {
    subtle.decrypt = decrypt;
  }
});

test('a phone that may only look cannot take over, whatever it sends', async (t) => {
  const s = setup(['screen']);
  t.after(() => s.view.close());
  await s.view.open('mac', 'screen', 1000);
  await until(() => !!s.view.state.picture, 'No picture came.');
  assert.equal(s.view.state.may, false);
  s.view.take();
  s.view.tap(0.5, 0.5);
  await new Promise((next) => setTimeout(next, 40));
  assert.deepEqual([s.view.state.mine, s.done, s.held.includes(true)], [false, [], false]);
});

test('the size is read from the header of a picture', () => {
  assert.deepEqual(jpegSize(jpeg(1440, 900, '')), { width: 1440, height: 900 });
  assert.equal(jpegSize(Buffer.from('not a picture at all')), undefined);
});

function filming() {
  const seen: number[] = [];
  let renewed = 0;
  let stopped = 0;
  let give!: (frame: VideoFrame) => void;
  const video: LiveSurface['video'] = async (_width, frame) => {
    give = frame;
    return {
      seen: (n) => void seen.push(n),
      renew: () => void renewed++,
      stop: () => void stopped++,
    };
  };
  const frame = (n: number, key = false, size = 40) =>
    give({ n, key, width: 1280, height: 800, data: new Uint8Array(size).fill(n) });
  return { video, seen, frame, renewed: () => renewed, stopped: () => stopped };
}

test('a phone that shows video gets it, in pieces when it has to, and says what it lost', async (t) => {
  const film = filming();
  const s = setup(['screen'], false, film.video);
  t.after(() => s.view.close());
  const drawn: { n: number; key: boolean; data: string }[] = [];
  s.view.show((message) => {
    if ('clear' in message) return;
    drawn.push(message);
    s.view.drawn(message.n);
  });
  await s.view.open('mac', 'screen', 1280);
  await until(() => s.view.state.phase === 'on', 'It did not open.');
  await new Promise((next) => setTimeout(next, 20));
  film.frame(1, true, 400_000);
  film.frame(2);
  await until(() => drawn.length === 2, 'The video did not come.');
  assert.equal(Buffer.from(drawn[0]!.data, 'base64').length, 400_000);
  assert.deepEqual([drawn[0]!.key, drawn[1]!.key], [true, false]);
  assert.deepEqual(s.view.state.video, { width: 1280, height: 800 });
  assert.ok(Math.max(...s.passed.map((parcel) => JSON.stringify(parcel).length)) < 256_000);
  await until(() => film.seen.includes(2), 'The computer does not know what was seen.');
  // One is missing, so the next cannot be drawn and a whole one is asked for.
  film.frame(4);
  await until(() => film.renewed() === 1, 'A new start was not asked for.');
  assert.equal(drawn.length, 2);
  film.frame(5, true);
  await until(() => drawn.length === 3, 'The video did not go on.');
  assert.equal(s.asked.length, 0);
  s.view.close();
  await until(() => film.stopped() === 1, 'The computer still films.');
});

test('pictures take the place of a video that either side cannot do', async (t) => {
  const none = setup(['screen'], false, async () => undefined);
  t.after(() => none.view.close());
  none.view.show(() => {});
  await none.view.open('mac', 'screen', 1000);
  await until(() => !!none.view.state.picture, 'No picture came from a computer without video.');

  const film = filming();
  const old = setup(['screen'], false, film.video);
  t.after(() => old.view.close());
  await old.view.open('mac', 'screen', 1000);
  await until(() => !!old.view.state.picture, 'No picture came to a phone without video.');
  // The decoder may be ready only later.
  old.view.show(() => {});
  await new Promise((next) => setTimeout(next, 40));
  film.frame(1, true);
  await until(() => !!old.view.state.video, 'It did not change to video.');
  assert.equal(old.view.state.picture, undefined);
});
