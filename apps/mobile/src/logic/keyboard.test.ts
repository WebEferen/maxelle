import assert from 'node:assert/strict';
import test from 'node:test';
import { keyboardRoom } from './keyboard.js';

test('the room follows the keyboard and never takes the whole window', () => {
  assert.equal(keyboardRoom(undefined, 852), 0);
  assert.equal(keyboardRoom({ screenY: 852, height: 336 }, 852), 0);
  assert.equal(keyboardRoom({ screenY: 516, height: 336 }, 852), 336);
  // The bar of suggestions makes it taller while it is open.
  assert.equal(keyboardRoom({ screenY: 472, height: 380 }, 852), 380);
  // Reported at the top of the window, as with cross-fade transitions.
  assert.equal(keyboardRoom({ screenY: 0, height: 336 }, 852), 336);
  assert.equal(keyboardRoom({ screenY: 0, height: 852 }, 852), 528);
  assert.equal(keyboardRoom({ screenY: 0, height: 0 }, 852), 0);
});
