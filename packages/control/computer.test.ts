import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Computer, computerTools } from './computer.js';
import type { ControlAsk } from './contracts.js';

/** A stand-in for the native helper: it speaks the same lines and reports what it was told. */
const helper = `
const seen = [];
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, op, ...args } = JSON.parse(line);
  if (op !== 'look' && op !== 'apps') seen.push(op + ':' + JSON.stringify(args));
  const items = [
    { text: seen.join(' ') }, { ref: 1, role: 'button', name: 'Delete' },
    { ref: 2, role: 'textbox', name: 'Note', value: 'old' }, { ref: 3, role: 'password', name: 'Code' },
    { ref: 4, role: 'button', name: 'Bold' }];
  const ok = op === 'look' ? { app: process.argv[1], window: 'W', items } : op === 'apps' ? ['Notes'] : null;
  console.log(JSON.stringify(op === 'screenshot' ? { id, error: 'permission:screen' } : { id, ok }));
  if (args.key === 'f1') console.log(JSON.stringify({ event: 'escape' }));
});`;

function driver(app: string, allowed = false) {
  let escapes = 0;
  const asks: ControlAsk[] = [];
  const computer = new Computer(process.execPath, () => escapes++, ['-e', helper, app]);
  const [tool, picture] = computerTools(computer);
  const context = {
    signal: new AbortController().signal,
    step: () => {},
    ask: async (ask: ControlAsk) => (asks.push(ask), allowed),
    clear: () => {},
  };
  return {
    computer,
    asks,
    escapes: () => escapes,
    act: async (...actions: object[]) => (await tool.run({ actions }, context)).text,
    look: () => picture.run({}, context),
  };
}

test('lasting steps in other apps wait for a yes, secrets are never typed', async (t) => {
  const { computer, act, asks, look, escapes } = driver('Notes');
  t.after(() => computer.close());
  await computer.prepare();
  assert.match(await act(), /\[2\] textbox "Note" = old/);
  const refused = await act({ do: 'click', ref: 1 }, { do: 'click', ref: 4 });
  assert.match(refused, /said no/);
  assert.doesNotMatch(refused, /press:/, 'nothing after a no is carried out');
  assert.equal(asks[0]?.text, 'Click "Delete" in Notes?');
  assert.match(await act({ do: 'type', ref: 3, text: '1234' }), /hand_over/);
  assert.match(await act({ do: 'type', ref: 4, text: 'x' }), /not a text field/);
  assert.match(await act({ do: 'type', ref: 2, text: 'new', enter: true }), /type:.*"new".*key:/);
  assert.equal(asks.length, 1, 'Enter is harmless in a notes app');
  await assert.rejects(look(), /no access to Screen Recording/);
  await act({ do: 'key', key: 'f1' });
  assert.equal(escapes(), 1);
});

test('Enter in a messenger counts as sending', async (t) => {
  const { computer, act, asks } = driver('Slack', true);
  t.after(() => computer.close());
  await act();
  assert.match(await act({ do: 'type', ref: 2, text: 'hi', enter: true }), /resume:.*key:/);
  assert.equal(asks[0]?.text, 'Send this in Slack?');
});

test('a slow screen is waited for, so the model does not have to ask again', async (t) => {
  const slow = `
  let pressed = 0, looks = 0;
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, op } = JSON.parse(line);
    if (op === 'press' || op === 'open') pressed = Date.now();
    const late = pressed ? Date.now() - pressed : 0;
    const items = [{ ref: 1, role: 'button', name: 'Go' }];
    if (late > 250) items.push({ text: 'first part' });
    if (late > 320) items.push({ text: 'second part' });
    console.log(JSON.stringify({ id, ok: op === 'look' ? { app: 'A', window: 'W', items } : null }));
  });`;
  const computer = new Computer(process.execPath, () => {}, ['-e', slow]);
  t.after(() => computer.close());
  const [tool] = computerTools(computer);
  const context = {
    signal: new AbortController().signal,
    step: () => {},
    ask: async () => true,
    clear: () => {},
  };
  const act = async (...actions: object[]) => (await tool.run({ actions }, context)).text;
  await act();
  assert.match(await act({ do: 'click', ref: 1 }), /first part/);
  await act({ do: 'open', app: 'A' });
  assert.match(await act({ do: 'open', app: 'A' }), /App: A/);
  const begun = Date.now();
  await act();
  assert.ok(Date.now() - begun < 400, 'only looking does not wait');
});

test('without the desktop app control says so', async () => {
  await assert.rejects(new Computer(undefined, () => {}).prepare(), /desktop app/);
});

// Runs on Windows in CI, where the freshly built helper drives a real Notepad.
const native = process.env.MAXELLE_CONTROL_TEST;
test(
  'types into a real Notepad',
  { skip: (!native || process.platform !== 'win32') && 'Needs the Windows helper.' },
  async (t) => {
    const computer = new Computer(native && fileURLToPath(new URL('file:///' + native)), () => {});
    t.after(() => computer.close());
    const [tool] = computerTools(computer);
    const context = {
      signal: new AbortController().signal,
      step: () => {},
      clear: () => {},
      ask: async () => false,
    };
    const act = async (...actions: object[]) => (await tool.run({ actions }, context)).text;
    let seen = await act({ do: 'open', app: 'Notepad' }, { do: 'type', text: 'Zażółć gęślą jaźń' });
    t.diagnostic(seen);
    assert.match(seen, /Zażółć gęślą jaźń/);
    const ref = Number(/\[(\d+)\] textbox/.exec(seen)?.[1]);
    seen = await act({ do: 'type', ref, text: 'Second' });
    assert.match(seen, /textbox .*= Second/);
    assert.match(await act({ do: 'open', app: 'Windows PowerShell' }), /off limits|no app called/);
    await act({ do: 'type', ref, text: '' });
  },
);
