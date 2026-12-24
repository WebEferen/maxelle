import assert from 'node:assert/strict';
import test from 'node:test';
import { createPhoneInput, question, type Target } from './phone-input.js';
import type { ComputerMessage, Input } from './protocol.js';

type Seen = Extract<Target, { blind?: undefined }>;
const at = (patch: Partial<Seen> = {}): Seen => ({
  role: 'button',
  name: 'Show more',
  submits: false,
  method: '',
  fields: 0,
  hint: '',
  editable: false,
  url: 'https://shop.test/cart',
  ...patch,
});
const field = at({ role: 'textbox', name: 'Note', editable: true });

test('the same things that hold an agent back are asked on the phone', () => {
  const tap = { kind: 'tap', at: { x: 0, y: 0 } } as const;
  const enter = { kind: 'Enter' } as const;
  const erase = { kind: 'Backspace' } as const;
  assert.equal(question(tap, at()), undefined);
  assert.equal(question(tap, at({ name: 'Buy now' })), 'Click "Buy now" on shop.test?');
  assert.equal(question(tap, at({ name: 'Usuń' })), 'Click "Usuń" on shop.test?');
  assert.match(question(tap, at({ submits: true, method: 'post', fields: 3 }))!, /^Click/);
  assert.equal(question(enter, field), undefined);
  assert.equal(
    question(enter, { ...field, url: 'https://mail.test/' }),
    'This sends the message on mail.test. Go on?',
  );
  assert.match(question(enter, { ...field, method: 'post', fields: 2 })!, /sends the form/);
  assert.equal(question(erase, field), undefined);
  assert.match(question(erase, at())!, /Press Delete/);
  assert.equal(question({ text: 'hello' }, field), undefined);
  assert.equal(question({ text: 'x' }, at({ role: 'password', name: 'Password' })), undefined);
  assert.match(question({ text: 'e' }, at())!, /shortcuts/);
  const frame: Target = { blind: true, url: 'https://shop.test/' };
  assert.match(question(tap, frame)!, /cannot be checked/);
  assert.equal(question(erase, frame), undefined);
  assert.match(question(erase, { blind: true, url: '' })!, /cannot be checked/);
  assert.equal(question({ text: '4242' }, frame), undefined);
});

test('one yes lets one step through, and only on what was asked about', async () => {
  const done: Input[] = [];
  const said: ComputerMessage[] = [];
  let targets = [at({ name: 'Send' })];
  const phone = createPhoneInput({
    look: async () => targets,
    act: async (input) => void done.push(input),
    say: (message) => said.push(message),
  });
  const tap = () => phone.input({ kind: 'up', x: 0.5, y: 0.5 });
  const asked = () => (said.at(-1) as { id: number }).id;

  // Only the end of a tap counts, so nothing is dragged.
  await phone.input({ kind: 'down', x: 0.1, y: 0.1 });
  await phone.input({ kind: 'move', x: 0.9, y: 0.9 });
  await tap();
  assert.equal(done.length, 0);
  await phone.answer(asked(), false);
  await phone.answer(asked(), true);
  assert.equal(done.length, 0);

  await tap();
  await phone.answer(asked(), true);
  await phone.answer(asked(), true);
  assert.deepEqual(
    done.splice(0).map((input) => input.kind),
    ['down', 'up'],
  );

  await tap();
  targets = [at({ name: 'Delete account' })];
  await phone.answer(asked(), true);
  assert.equal(done.length, 0);
  assert.equal(said.at(-1)!.t, 'note');

  // Another step takes the place of the one that waits.
  await tap();
  const old = asked();
  targets = [field];
  await phone.input({ kind: 'text', text: 'one\ntwo' });
  await phone.answer(old, true);
  assert.deepEqual(done.splice(0), [{ kind: 'text', text: 'one two' }]);
  await phone.input({
    kind: 'key',
    down: true,
    key: 'Tab',
    code: 'Tab',
    keyCode: 9,
    modifiers: 2,
  });
  assert.equal(done.length, 0);
  // Not a web page: a document editor there gets what is typed.
  targets = [];
  await tap();
  assert.equal(done.length, 2);
});
