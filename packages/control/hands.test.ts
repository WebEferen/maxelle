import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Input } from '../cloud-computer/protocol.js';
import { Browser } from './browser.js';
import { Chromium, findBrowser } from './chromium.js';
import { yielding } from './cloud.js';
import { Computer } from './computer.js';
import { browserHands, createTurns, screenHands } from './hands.js';

const page = `<!doctype html><title>Mail</title><style>*{margin:0}button,input,div{position:absolute;width:200px;height:40px}</style>
<button style="top:0" onclick="this.textContent='pressed'">Notes</button><button style="top:50px">Send</button>
<input style="top:100px" aria-label=Name oninput="document.title=value">
<div style="top:150px;height:100px;overflow:auto" id=list><p style="height:900px">List</p></div>
<iframe style="position:absolute;top:300px" sandbox srcdoc="<button>Pay</button>"></iframe>`;

test(
  'a phone taps, types and scrolls in a real page, and an agent does not read what it wrote',
  { skip: !findBrowser() && 'No supported browser is installed.' },
  async (t) => {
    const server = createServer((_, response) => {
      response.setHeader('content-type', 'text/html');
      response.end(page);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const profile = await mkdtemp(join(tmpdir(), 'maxelle-hands-'));
    const view = new Chromium({ profile, headless: true });
    const browser = new Browser(view);
    t.after(async () => {
      await browser.close();
      server.close();
      server.closeAllConnections();
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });
    await view.open(`http://127.0.0.1:${port}/`);
    const size = (await view.evaluate('({ w: innerWidth, h: innerHeight })')) as {
      w: number;
      h: number;
    };
    const at = (y: number) => ({ x: 20 / size.w, y: y / size.h });
    const hands = browserHands(browser);
    const tap = async (y: number) => {
      await hands.input({ kind: 'down', ...at(y), button: 'left', count: 1 });
      await hands.input({ kind: 'up', ...at(y), button: 'left', count: 1 });
    };
    const target = (y: number) => hands.at(at(y).x, at(y).y);

    assert.equal((await target(10))?.name, 'Notes');
    assert.equal((await target(10))?.sends, false);
    assert.equal((await target(60))?.sends, true);
    assert.equal((await target(310))?.sends, true, 'a page from elsewhere always asks');
    await tap(10);
    assert.match(await browser.look(), /pressed/);

    await tap(110);
    assert.equal((await hands.focused())?.role, 'textbox');
    await hands.input({ kind: 'text', text: 'zażółć 42' });
    assert.equal(await view.evaluate('document.title'), 'zażółć 42');
    const seen = await browser.look();
    assert.match(seen, /textbox "Name" \(filled in by the person\)/);
    await hands.input({
      kind: 'key',
      down: true,
      key: 'Backspace',
      code: 'Backspace',
      keyCode: 8,
      modifiers: 0,
    });
    assert.equal(await view.evaluate('document.title'), 'zażółć 4');

    await hands.input({ kind: 'wheel', ...at(200), dx: 0, dy: 300 });
    assert.equal(await view.evaluate('list.scrollTop'), 300);
  },
);

test('an agent waits while a phone is in control and looks again afterwards', async () => {
  const turns = createTurns();
  const clicks: number[] = [];
  const view = yielding(
    { click: async (x: number) => void clicks.push(x) } as unknown as Chromium,
    turns,
  );
  await view.click(1, 1);
  turns.hold(true);
  turns.hold(true);
  const waiting = view.click(2, 2);
  await new Promise((next) => setTimeout(next, 10));
  assert.deepEqual(clicks, [1]);
  turns.hold(false);
  await assert.rejects(waiting, /Look again/);
  await view.click(3, 3);
  assert.deepEqual(clicks, [1, 3]);
});

/** Speaks the lines of the native helper and says when the person touched the computer. */
const helper = `
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, op, ...args } = JSON.parse(line);
  const ok = op === 'phone_at' ? { role: 'button', name: 'Copy', app: args.x > 0.5 ? 'Passwords' : 'Notes', closed: args.x > 0.5 } : null;
  console.log(JSON.stringify({ id, ok }));
  if (op === 'phone_input' && args.input.kind === 'text') console.log(JSON.stringify({ event: 'touched' }));
});`;

test('the screen keeps closed apps closed and tells when the person is back', async (t) => {
  const computer = new Computer(process.execPath, () => {}, ['-e', helper]);
  t.after(() => computer.close());
  const hands = screenHands(computer);
  let touched = 0;
  await hands.begin!(() => void touched++);
  assert.deepEqual(await hands.at(0.1, 0.1), { role: 'button', name: 'Copy', app: 'Notes' });
  await assert.rejects(hands.at(0.9, 0.1), /Passwords can be used only at the computer/);
  const text: Input = { kind: 'text', text: 'a' };
  await hands.input(text);
  await hands.focused().catch(() => {});
  assert.equal(touched, 1);
  await hands.release();
  await hands.input(text);
  await hands.focused().catch(() => {});
  assert.equal(touched, 1);
});
