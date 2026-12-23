import assert from 'node:assert/strict';
import test from 'node:test';
import type { CloudComputerView } from '@maxelle/desktop-platform';
import type { LiveControl } from './control.js';
import { controlSwitches } from './views/access.js';
import {
  cloudStatusLine,
  cloudTabs,
  cloudWaiting,
  hoursLeft,
  isEmptyPicture,
  keyInput,
  pointOn,
  shownAddress,
} from './views/cloud-pane.js';
import { liveControl } from './views/control-card.js';

const view: CloudComputerView = {
  state: 'on',
  held: false,
  secondsLeft: 3600,
  error: '',
  tabs: [],
  shown: '',
  seq: 1,
  width: 1280,
  height: 720,
  data: '',
};
const live = (ask?: 'approve' | 'hand-over'): LiveControl => ({
  target: 'cloud',
  status: {
    id: 'a',
    state: ask ? 'waiting' : 'running',
    steps: ['Opening example.com'],
    work: [],
    text: '',
    ...(ask ? { ask: { id: 'q', kind: ask, text: 'Sign in <here>' } } : {}),
  },
});
const buttons = (html: string) =>
  [...html.matchAll(/data-cloud="(\w+)"/g)].map((found) => found[1]);

test('the pane says who is in control and offers what fits', () => {
  const idle = cloudStatusLine(view, undefined);
  assert.deepEqual(buttons(idle), ['take']);
  assert.doesNotMatch(idle, /in control/);
  const working = cloudStatusLine(view, live());
  assert.match(working, /Maxelle is in control/);
  assert.deepEqual(buttons(working), ['take', 'stop']);
  const signIn = cloudStatusLine(view, live('hand-over'));
  assert.match(signIn, /Sign in &lt;here&gt;/);
  assert.match(signIn, /Sign in yourself/);
  assert.deepEqual(buttons(signIn), ['decline', 'take']);
  assert.deepEqual(buttons(cloudStatusLine(view, live('approve'))), ['decline', 'allow']);
  const mine = cloudStatusLine({ ...view, held: true }, live('hand-over'));
  assert.match(mine, /You are in control/);
  assert.deepEqual(buttons(mine), ['give']);
  const off = { ...view, state: 'off' as const, error: 'No hours left.' };
  assert.deepEqual(buttons(cloudStatusLine(off, undefined)), ['start']);
  assert.match(cloudStatusLine(off, undefined), /No hours left/);
  assert.match(cloudWaiting({ ...view, state: 'starting' }), /Starting/);
});

test('hours and pointer positions', () => {
  assert.equal(hoursLeft(-1), '');
  assert.equal(hoursLeft(30 * 3600), '30 h 0 min left this month');
  assert.equal(hoursLeft(59 * 60 + 5), '59 min left this month');
  const box = { left: 100, top: 50, width: 400, height: 400 };
  const picture = { width: 800, height: 400 };
  // The picture sits in the middle of a taller box.
  assert.deepEqual(pointOn(box, picture, 300, 250), { x: 0.5, y: 0.5 });
  assert.equal(pointOn(box, picture, 300, 100), undefined);
  assert.equal(pointOn(box, { width: 0, height: 0 }, 300, 250), undefined);
});

test('keys reach the page as the letters or shortcuts they are', () => {
  const event = (key: string, more: object = {}) =>
    ({ key, code: '', keyCode: 65, ...more }) as KeyboardEvent;
  assert.deepEqual(keyInput(event('ą', { altKey: true }), true), {
    kind: 'key',
    down: true,
    key: 'ą',
    code: '',
    keyCode: 65,
    modifiers: 0,
    text: 'ą',
  });
  const all = keyInput(event('a', { metaKey: true }), true);
  assert.ok(all.kind === 'key' && all.modifiers === 2 && all.text === undefined);
  const enter = keyInput(event('Enter'), true);
  assert.ok(enter.kind === 'key' && enter.text === '\r');
});

test('signing in is offered as take-over, and Basic sees the Premium row', () => {
  const card = liveControl('Mira', live('hand-over'));
  assert.match(card, /Sign in yourself/);
  assert.match(card, /data-id="take"/);
  const system = { platform: '', permissions: [] };
  const choices = { browser: true, computer: false };
  const basic = controlSwitches(
    'control:',
    { ...choices, cloud: { plan: 'basic', on: true } },
    system,
  );
  assert.match(basic, /plan-row/);
  assert.doesNotMatch(basic, /control:cloud/);
  const paid = controlSwitches(
    'control:',
    { ...choices, cloud: { plan: 'premium', on: true } },
    system,
  );
  assert.match(paid, /Use the cloud computer/);
  assert.doesNotMatch(paid, /plan-row/);
});

test('the picture shows only after the browser there has drawn something', () => {
  const bands = [170, 222, 222, 13].flatMap((shade) =>
    Array.from({ length: 8 }, () => [shade, shade, shade, 255]).flat(),
  );
  assert.ok(isEmptyPicture(bands, 8));
  bands[8 * 4 + 12] = 40;
  assert.ok(!isEmptyPicture(bands, 8));
  const start = { ...view, shown: 'a', tabs: [{ id: 'a', title: '', url: 'about:blank' }] };
  assert.match(cloudWaiting(start), /What should we open/);
  assert.match(cloudWaiting(start, true), /Opening the page/);
  assert.match(cloudWaiting(view), /Opening the page/);
});

test('the window shows the tabs and the address of the browser there', () => {
  const browsing = {
    ...view,
    shown: 'b',
    tabs: [
      { id: 'a', title: '', url: 'about:blank' },
      { id: 'b', title: '<News>', url: 'https://news.test/top' },
    ],
  };
  const html = cloudTabs(browsing);
  assert.match(html, /New tab/);
  assert.match(html, /&lt;News&gt;/);
  assert.equal(html.match(/data-on/g)?.length, 1);
  assert.equal(shownAddress(browsing), 'https://news.test/top');
  assert.equal(shownAddress({ ...browsing, shown: 'a' }), '');
  assert.equal(cloudTabs(view), '');
});
