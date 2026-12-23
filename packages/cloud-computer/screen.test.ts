import assert from 'node:assert/strict';
import test from 'node:test';
import type { Input } from './protocol.js';
import { commandsFor, pictures } from './screen.js';

const key = (name: string, modifiers = 0, down = true): Input => ({
  kind: 'key',
  down,
  key: name,
  code: '',
  keyCode: 0,
  modifiers,
});

test('keys and the pointer become commands for the desktop', () => {
  assert.deepEqual(commandsFor(key('a')), ['key', 'U0061']);
  assert.deepEqual(commandsFor(key('Ł', 8)), ['key', 'U0141']);
  assert.deepEqual(commandsFor(key('c', 2)), ['key', 'ctrl+U0063']);
  assert.deepEqual(commandsFor(key('T', 10)), ['key', 'ctrl+shift+U0054']);
  assert.deepEqual(commandsFor(key('Tab', 8)), ['key', 'shift+Tab']);
  assert.deepEqual(commandsFor(key('a', 0, false)), []);
  // Nothing that is not a key gets through as one.
  for (const name of ['Shift', 'Super_L', 'constructor', '--help', '\n'])
    assert.deepEqual(commandsFor(key(name)), [], name);
  assert.deepEqual(commandsFor({ kind: 'down', x: 1, y: 0.5, button: 'right' }), [
    ...['mousemove', '1279', '400', 'mousedown', '3'],
  ]);
  assert.deepEqual(commandsFor({ kind: 'move', x: -3, y: Number.NaN }), ['mousemove', '0', '0']);
  assert.deepEqual(commandsFor({ kind: 'wheel', x: 0, y: 0, dx: 0, dy: 120 }).slice(3), [
    ...['click', '--repeat', '2', '--delay', '4', '5'],
  ]);
});

test('a stream is cut into pictures and the same one is sent once', () => {
  const got: string[] = [];
  const read = pictures((jpeg) => got.push(Buffer.from(jpeg).toString('hex')));
  const [one, two] = ['ffd8aaffd9', 'ffd8bbffd9'];
  const bytes = Buffer.from(one + one + two, 'hex');
  for (const [from, to] of [
    [0, 4],
    [4, 11],
    [11, 15],
  ])
    read(bytes.subarray(from, to));
  assert.deepEqual(got, [one, two]);
});
