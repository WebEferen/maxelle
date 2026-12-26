import assert from 'node:assert/strict';
import test from 'node:test';
import { liveViewKey, type ApprovalKey, type LiveScope } from '../core/index.js';
import { createWatchView } from '../../apps/mobile/src/logic/watch.js';
import type { LiveParcel } from '../sync/live-wire.js';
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

function setup(allowed: LiveScope[] = ['window', 'screen']) {
  const passed: LiveParcel[] = [];
  const ears = new Set<(parcel: unknown) => void>();
  let connected = true;
  let shot = () => jpeg(1280, 800, 'one').toString('base64');
  const asked: number[] = [];
  const carry = (parcel: object) => JSON.parse(JSON.stringify(parcel)) as LiveParcel;
  const watch = createWatch({
    device: () => 'mac',
    every: 5,
    send: (parcel) => {
      passed.push(parcel);
      if (connected) ears.forEach((ear) => ear(carry(parcel)));
    },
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
  };
}

test('a phone sees the screen, sealed, and the computer knows who is watching', async (t) => {
  const s = setup();
  t.after(() => s.view.close());
  await s.view.open('mac', 'screen', 1000);
  await until(() => !!s.view.state.picture, 'No picture came.');
  assert.deepEqual([s.view.state.phase, s.asked[0]], ['on', 1000]);
  assert.deepEqual([s.view.state.picture!.width, s.view.state.picture!.height], [1280, 800]);
  assert.deepEqual(s.watch.view(), { id: 'p', name: 'My phone', scope: 'screen' });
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

test('the size is read from the header of a picture', () => {
  assert.deepEqual(jpegSize(jpeg(1440, 900, '')), { width: 1440, height: 900 });
  assert.equal(jpegSize(Buffer.from('not a picture at all')), undefined);
});
