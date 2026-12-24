import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { WebSocketServer, type WebSocket as Peer } from 'ws';
import { Cdp } from '../control/cdp.js';
import { socketAddress, subprotocol, ViewerClient, type Input } from './protocol.js';
import type { Picture, Screen } from './screen.js';
import { createComputer } from './server.js';
import { signToken } from './token.js';

const secret = 'k'.repeat(64);
const secretText = 'Quillon-7731';

/** Answers as a browser with one page. Its field holds `field.text` while the keys go to it. */
async function fakeBrowser() {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  const sent: string[] = [];
  const peers: Peer[] = [];
  const field = { text: '', focused: true };
  server.on('connection', (peer) => {
    peers.push(peer);
    peer.on('message', (data) => {
      const { id, method, params, sessionId } = JSON.parse(String(data)) as {
        id: number;
        method: string;
        params: { behavior?: string; expression?: string };
        sessionId?: string;
      };
      sent.push(method + (params.behavior ? ':' + params.behavior : ''));
      const reply = (result: object) => peer.send(JSON.stringify({ id, result, sessionId }));
      if (method === 'Target.setAutoAttach')
        peer.send(
          JSON.stringify({
            method: 'Target.attachedToTarget',
            params: { sessionId: 'S1', targetInfo: { targetId: 'T1', type: 'page' } },
          }),
        );
      if (method === 'Runtime.evaluate') {
        const asked = params.expression?.includes('hasFocus');
        const value = asked ? (field.focused ? '+' + field.text : '') : field.text;
        return reply({ result: { value } });
      }
      reply({});
    });
  });
  const address = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const emit = (message: object) => peers.forEach((peer) => peer.send(JSON.stringify(message)));
  return { server, address, sent, emit, field };
}

function fakeScreen(typed: (input: Input) => void) {
  const pictures: Picture[] = [];
  const asked: string[] = [];
  let draw: (jpeg: Uint8Array) => void = () => {};
  const screen: Screen = {
    film(picture, onFrame) {
      pictures.push(picture);
      draw = onFrame;
      return () => (draw = () => {});
    },
    input: async (input) => typed(input),
    async ask(op, args) {
      asked.push(op + JSON.stringify(args));
      if (op === 'open') throw new Error('There is no app called ' + String(args.name));
      return op === 'screenshot' ? { image: secretText } : { app: 'Mousepad', window: secretText };
    },
  };
  return { screen, pictures, asked, draw: (jpeg: Uint8Array) => draw(jpeg) };
}

test('sockets need a token of their own role, and the agent waits during take-over', async (t) => {
  const browser = await fakeBrowser();
  const inputs: Input[] = [];
  const desktop = fakeScreen((input) => {
    inputs.push(input);
    if (input.kind === 'text') browser.field.text = input.text;
  });
  let started = 0;
  const computer = createComputer({
    secret,
    screen: desktop.screen,
    downloads: '/nowhere',
    async browser() {
      started++;
      return browser.address;
    },
  });
  computer.server.listen(0, '127.0.0.1');
  await once(computer.server, 'listening');
  t.after(() => {
    computer.close();
    browser.server.clients.forEach((peer) => peer.terminate());
    browser.server.close();
  });
  const base = `http://127.0.0.1:${(computer.server.address() as AddressInfo).port}`;
  const later = Date.now() + 60_000;
  const agentToken = signToken(secret, 'agent', later);
  const viewerToken = signToken(secret, 'viewer', later);

  const refused = async (url: string, protocols: string[]) =>
    assert.rejects(Cdp.connect(url, protocols.length ? protocols : undefined));
  await refused(socketAddress(base, 'agent'), []);
  await refused(socketAddress(base, 'agent'), [subprotocol]);
  await refused(socketAddress(base, 'agent'), [subprotocol, viewerToken]);
  await refused(socketAddress(base, 'viewer'), [subprotocol, agentToken]);
  await refused(socketAddress(base, 'desktop'), [subprotocol, viewerToken]);
  assert.equal(started, 0);
  await refused(socketAddress(base, 'agent'), [subprotocol, signToken(secret, 'agent', 1)]);
  await refused(socketAddress(base, 'agent') + '?token=' + agentToken, []);

  const agent = await Cdp.connect(socketAddress(base, 'agent'), [subprotocol, agentToken]);
  const got: unknown[] = [];
  agent.on('Target.targetInfoChanged', (params) => got.push(params));
  agent.on('Network.requestWillBeSent', (params) => got.push(params));
  await assert.rejects(agent.send('Browser.getVersion'), /not allowed/);
  await agent.send('Page.enable', {}, 'S1');

  let held = false;
  const frames: number[][] = [];
  const viewer = new ViewerClient(base, viewerToken, {
    frame: ({ width, jpeg }) => frames.push([width, jpeg.length]),
    control: (_somebody, mine) => (held = mine),
    closed() {},
  });
  await viewer.ready;
  const until = async (done: () => boolean) => {
    for (let tries = 0; tries < 200 && !done(); tries++) await pause(10);
    assert.ok(done());
  };
  viewer.watch(640);
  await until(() => desktop.pictures.length === 1);
  desktop.draw(new Uint8Array(5));
  await until(() => frames.length === 1);
  assert.deepEqual(frames, [[1280, 5]]);

  const apps = new WebSocket(socketAddress(base, 'desktop'), [subprotocol, agentToken]);
  await once(apps, 'open');
  const ask = async (request: object) => {
    apps.send(JSON.stringify({ id: 1, ...request }));
    const [event] = (await once(apps, 'message')) as [MessageEvent];
    return JSON.parse(String(event.data)) as { ok?: unknown; error?: string };
  };
  assert.match((await ask({ op: 'run', text: 'id' })).error!, /not allowed/);
  await ask({ op: 'type', ref: 2, text: 'a', path: '/etc' });
  assert.deepEqual(desktop.asked.splice(0), ['type{"ref":2,"text":"a"}']);
  assert.match((await ask({ op: 'open', name: 'x' })).error!, /no app called x/);

  // Input without control does nothing.
  viewer.input({ kind: 'text', text: 'ignored' });
  assert.ok(!browser.sent.includes('Browser.setDownloadBehavior:allow'));
  viewer.take();
  await until(() => held);
  assert.equal(inputs.length, 0);
  assert.ok(browser.sent.includes('Browser.setDownloadBehavior:allow'));
  // Taking over makes the picture smooth.
  assert.ok(desktop.pictures.at(-1)!.rate > desktop.pictures[0]!.rate);
  // The person sees their own pointer, so the picture has none.
  assert.deepEqual([desktop.pictures[0]!.pointer, desktop.pictures.at(-1)!.pointer], [true, false]);
  // Moves that wait are skipped, but never one before a click.
  for (let step = 1; step <= 40; step++) viewer.input({ kind: 'move', x: step / 100, y: 0 });
  viewer.input({ kind: 'down', x: 0.4, y: 0 });
  viewer.input({ kind: 'move', x: 0.9, y: 0 });
  await until(() => inputs.some((input) => input.kind === 'move' && input.x === 0.9));
  const kinds = inputs.map((input) => input.kind);
  assert.equal(kinds.at(-2), 'down');
  assert.deepEqual(inputs.at(-3), { kind: 'move', x: 0.4, y: 0 });
  assert.ok(inputs.length <= 42);
  inputs.splice(0);
  const before = browser.sent.length;
  await assert.rejects(agent.send('Page.captureScreenshot', {}, 'S1'), /in control/);
  assert.equal(browser.sent.length, before);
  desktop.asked.splice(0);
  assert.match((await ask({ op: 'screenshot' })).error!, /in control/);
  assert.deepEqual(desktop.asked, []);
  got.splice(0);
  // An address, or a text in another app, is no secret. What goes into a page is.
  browser.field.focused = false;
  viewer.input({ kind: 'text', text: 'https://x.test/' });
  await until(() => inputs.length === 1);
  await pause(30);
  browser.field.focused = true;
  viewer.input({ kind: 'text', text: secretText });
  await until(() => inputs.length === 2);
  browser.emit({
    method: 'Target.targetInfoChanged',
    params: { targetInfo: { url: 'https://x.test/?q=' + secretText } },
  });
  browser.emit({ method: 'Network.requestWillBeSent', params: { body: secretText } });
  await pause(50);
  assert.deepEqual(got, []);
  viewer.give();
  await until(() => !held && got.length > 0);

  // A phone holds it, and the computer of the person goes first.
  let phoneHolds = false;
  const phone = new ViewerClient(base, viewerToken, {
    frame() {},
    control: (_somebody, mine) => (phoneHolds = mine),
    closed() {},
  });
  await phone.ready;
  phone.take();
  await until(() => phoneHolds);
  viewer.take();
  await pause(50);
  assert.ok(!held && phoneHolds);
  viewer.take(true);
  await until(() => held && !phoneHolds);
  viewer.give();
  await until(() => !held);
  phone.close();
  assert.deepEqual(got.slice(-1), [
    { targetInfo: { url: 'https://x.test/?q=[typed by the person]' } },
  ]);
  const { frameTree } = await agent.send('Page.getFrameTree', {}, 'S1');
  assert.equal(frameTree, undefined);
  const read = await agent.send('Runtime.evaluate', { expression: '1', contextId: 1 }, 'S1');
  assert.deepEqual(read, { result: { value: '[typed by the person]' } });
  assert.equal(
    browser.sent
      .filter((line) => line.startsWith('Browser.'))
      .at(-1)
      ?.slice(-4),
    'deny',
  );
  assert.deepEqual((await ask({ op: 'look' })).ok, {
    app: 'Mousepad',
    window: '[typed by the person]',
  });
  apps.close();
  agent.close();
  viewer.close();
});
