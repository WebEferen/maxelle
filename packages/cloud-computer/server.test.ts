import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { WebSocketServer, type WebSocket as Peer } from 'ws';
import { Cdp } from '../control/cdp.js';
import { socketAddress, subprotocol, ViewerClient, type Tab } from './protocol.js';
import { createComputer } from './server.js';
import { signToken } from './token.js';

const secret = 'k'.repeat(64);
const secretText = 'Quillon-7731';

/** Answers as a browser with one page whose focused field holds what was last inserted. */
async function fakeBrowser() {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  const sent: string[] = [];
  const peers: Peer[] = [];
  let field = '';
  server.on('connection', (peer) => {
    peers.push(peer);
    peer.on('message', (data) => {
      const { id, method, params, sessionId } = JSON.parse(String(data)) as {
        id: number;
        method: string;
        params: { text?: string; expression?: string };
        sessionId?: string;
      };
      sent.push(method);
      if (method === 'Input.insertText') field = params.text ?? '';
      const reply = (result: object) => peer.send(JSON.stringify({ id, result, sessionId }));
      if (method === 'Target.setAutoAttach')
        peer.send(
          JSON.stringify({
            method: 'Target.attachedToTarget',
            params: { sessionId: 'S1', targetInfo: { targetId: 'T1', type: 'page' } },
          }),
        );
      if (method === 'Runtime.evaluate') return reply({ result: { value: field } });
      reply({});
    });
  });
  const address = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const emit = (message: object) => peers.forEach((peer) => peer.send(JSON.stringify(message)));
  return { server, address, sent, emit };
}

test('sockets need a token of their own role, and the agent waits during take-over', async (t) => {
  const browser = await fakeBrowser();
  const computer = await createComputer({ secret, browser: browser.address });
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
  await refused(socketAddress(base, 'agent'), [subprotocol, signToken(secret, 'agent', 1)]);
  await refused(socketAddress(base, 'agent') + '?token=' + agentToken, []);

  const agent = await Cdp.connect(socketAddress(base, 'agent'), [subprotocol, agentToken]);
  const got: unknown[] = [];
  agent.on('Target.targetInfoChanged', (params) => got.push(params));
  agent.on('Network.requestWillBeSent', (params) => got.push(params));
  await assert.rejects(agent.send('Browser.getVersion'), /not allowed/);
  await agent.send('Page.enable', {}, 'S1');

  let held = false;
  let open: Tab[] = [];
  const viewer = new ViewerClient(base, viewerToken, {
    frame() {},
    control: (_somebody, mine) => (held = mine),
    tabs: (tabs) => (open = tabs),
    closed() {},
  });
  await viewer.ready;
  const until = async (done: () => boolean) => {
    for (let tries = 0; tries < 200 && !done(); tries++) await pause(10);
    assert.ok(done());
  };
  open = [];
  viewer.watch(640);
  await until(() => open.length === 1);
  viewer.unwatch();
  // Input without control does nothing.
  viewer.input({ kind: 'text', text: 'ignored' });
  viewer.input({ kind: 'open', url: 'https://example.com/' });
  viewer.take();
  await until(() => held);
  assert.ok(!browser.sent.includes('Input.insertText'));
  assert.ok(!browser.sent.includes('Page.navigate'));
  // Only a public address opens, also for the person.
  viewer.input({ kind: 'open', url: 'http://169.254.169.254/' });
  viewer.input({ kind: 'open', url: 'file:///etc/passwd' });
  viewer.input({ kind: 'open', url: 'https://example.com/' });
  await until(() => browser.sent.includes('Page.navigate'));
  assert.equal(browser.sent.filter((method) => method === 'Page.navigate').length, 1);
  const before = browser.sent.length;
  await assert.rejects(agent.send('Page.captureScreenshot', {}, 'S1'), /in control/);
  assert.equal(browser.sent.length, before);
  browser.emit({
    method: 'Target.targetInfoChanged',
    params: { targetInfo: { targetId: 'T1', title: 'Example', url: 'https://example.com/' } },
  });
  await until(() => open[0]?.title === 'Example');
  assert.deepEqual(open, [{ id: 'T1', title: 'Example', url: 'https://example.com/' }]);
  got.splice(0);
  // The last tab gets a new one before it closes, or the browser would end.
  viewer.input({ kind: 'tab', id: 'other', what: 'close' });
  viewer.input({ kind: 'tab', id: 'T1', what: 'close' });
  await until(() => browser.sent.includes('Target.closeTarget'));
  assert.deepEqual(browser.sent.slice(-2), ['Target.createTarget', 'Target.closeTarget']);
  viewer.input({ kind: 'text', text: secretText });
  await until(() => browser.sent.includes('Input.insertText'));
  browser.emit({
    method: 'Target.targetInfoChanged',
    params: { targetInfo: { url: 'https://x.test/?q=' + secretText } },
  });
  browser.emit({ method: 'Network.requestWillBeSent', params: { body: secretText } });
  await pause(50);
  assert.deepEqual(got, []);
  viewer.give();
  await until(() => !held && got.length > 1);
  assert.deepEqual(got.slice(-1), [
    { targetInfo: { url: 'https://x.test/?q=[typed by the person]' } },
  ]);
  const { frameTree } = await agent.send('Page.getFrameTree', {}, 'S1');
  assert.equal(frameTree, undefined);
  const read = await agent.send('Runtime.evaluate', { expression: '1', contextId: 1 }, 'S1');
  assert.deepEqual(read, { result: { value: '[typed by the person]' } });
  agent.close();
  viewer.close();
});
