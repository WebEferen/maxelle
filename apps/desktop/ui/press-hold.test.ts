import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { installPressHold } from './press-hold.js';

type Init = { button?: number; buttons?: number; isPrimary?: boolean };

function setup() {
  const dom = new JSDOM('<!doctype html><body></body>');
  const { document, window } = dom.window;
  const draws: boolean[] = [];
  const hold = installPressHold((background) => draws.push(background), document, window as never);
  const fire = (type: string, init: Init = {}, target: EventTarget = document) => {
    const event = new window.Event(type, { bubbles: true });
    Object.assign(event, { button: 0, buttons: 0, isPrimary: true }, init);
    target.dispatchEvent(event);
  };
  const later = () => new Promise((resolve) => setTimeout(resolve, 5));
  const press = () => fire('pointerdown', { button: 0, buttons: 1 });
  return { hold, draws, fire, later, press, window };
}

test('a redraw during a primary press waits for the release and the click', async () => {
  const { hold, draws, fire, later, press } = setup();
  press();
  assert.equal(hold.hold(false), true);
  fire('pointerup', { button: 0, buttons: 0 });
  assert.deepEqual(draws, []);
  await later();
  assert.deepEqual(draws, [false]);
});

test('a held foreground draw is replayed as a foreground draw', async () => {
  const { hold, draws, fire, later, press } = setup();
  press();
  assert.equal(hold.hold(true), true);
  assert.equal(hold.hold(false), true);
  fire('pointerup');
  await later();
  assert.deepEqual(draws, [false]);
});

test('a secondary button does not hold redraws', () => {
  const { hold, fire } = setup();
  fire('pointerdown', { button: 2, buttons: 2 });
  assert.equal(hold.pressed, false);
  assert.equal(hold.hold(false), false);
});

for (const type of ['pointercancel', 'contextmenu', 'dragstart', 'keydown'])
  test(`${type} releases a press whose pointerup never came`, async () => {
    const { hold, draws, fire, later, press } = setup();
    press();
    assert.equal(hold.hold(false), true);
    fire(type);
    assert.equal(hold.pressed, false);
    assert.equal(hold.hold(false), false);
    await later();
    assert.deepEqual(draws, [false]);
  });

test('window blur releases a press whose pointerup never came', async () => {
  const { hold, draws, later, press, window } = setup();
  press();
  assert.equal(hold.hold(true), true);
  window.dispatchEvent(new window.Event('blur'));
  assert.equal(hold.pressed, false);
  await later();
  assert.deepEqual(draws, [true]);
});

test('a pointer moving with no button down releases a missed pointerup', async () => {
  const { hold, draws, fire, later, press } = setup();
  press();
  fire('pointermove', { buttons: 1 });
  assert.equal(hold.pressed, true);
  assert.equal(hold.hold(false), true);
  fire('pointermove', { buttons: 0 });
  assert.equal(hold.pressed, false);
  await later();
  assert.deepEqual(draws, [false]);
});

test('another button coming up does not release a held primary button', () => {
  const { hold, fire, press } = setup();
  press();
  fire('pointerup', { button: 2, buttons: 1 });
  assert.equal(hold.pressed, true);
});

test('a draw meant for a press, such as unfolding a group in a drag, is not held', async () => {
  const { hold, draws, fire, later, press } = setup();
  press();
  assert.equal(hold.hold(true), true);
  assert.equal(hold.hold(false, true), false);
  fire('pointerup');
  await later();
  // The draw during the press already showed what was postponed.
  assert.deepEqual(draws, []);
});
