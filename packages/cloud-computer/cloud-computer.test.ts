import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import test from 'node:test';
import { isPrivateAddress, refusedUrl } from './address.js';
import { checkCommand, Private } from './filter.js';
import { packFrame, readFrame } from './protocol.js';
import { filteringProxy } from './proxy.js';
import { signToken, verifyToken } from './token.js';

const secret = 'a'.repeat(64);

test('a token opens only while it lasts, for its role, and unchanged', () => {
  const token = signToken(secret, 'viewer', 1000);
  assert.equal(verifyToken(secret, token, 999), 'viewer');
  assert.equal(verifyToken(secret, token, 1000), undefined);
  assert.equal(verifyToken('b'.repeat(64), token, 0), undefined);
  assert.equal(verifyToken('', token, 0), undefined);
  // Another role in the same envelope does not match its signature.
  const forged = Buffer.from(JSON.stringify({ r: 'agent', e: 1000 })).toString('base64url');
  assert.equal(verifyToken(secret, forged + '.' + token.split('.')[1], 0), undefined);
  for (const broken of [token + 'x', token + '.y', 'x', '', token.slice(0, -1)])
    assert.equal(verifyToken(secret, broken, 0), undefined, broken);
});

test('private, loopback, link-local and metadata addresses are refused', () => {
  for (const address of [
    '127.0.0.1',
    '10.1.2.3',
    '172.31.255.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.100.100.200',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fd00:ec2::254',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:a9fe:a9fe',
    '64:ff9b::a9fe:a9fe',
    '2002:7f00:1::',
    'not an address',
  ])
    assert.equal(isPrivateAddress(address), true, address);
  for (const address of ['93.184.216.34', '2606:4700::1111', '::ffff:93.184.216.34'])
    assert.equal(isPrivateAddress(address), false, address);
});

test('only public http addresses may be opened', () => {
  for (const url of [
    'file:///etc/passwd',
    'chrome://settings',
    'javascript:alert(1)',
    'data:text/html,x',
    'view-source:https://example.com',
    'ftp://example.com',
    'http://localhost:3000',
    'http://api.localhost',
    'http://printer.local',
    'http://metadata.google.internal/',
    'http://2130706433/',
    'http://0x7f.1/',
    'http://[::1]/',
    'http://[::ffff:169.254.169.254]/',
    'https://user@10.0.0.1/',
  ])
    assert.ok(refusedUrl(url), url);
  for (const url of ['https://example.com/a?b=c', 'http://93.184.216.34', 'about:blank'])
    assert.equal(refusedUrl(url), undefined, url);
});

test('the proxy refuses names that lead to private addresses, on every kind of request', async (t) => {
  const answers: Record<string, string[]> = {
    'rebind.test': ['93.184.216.34', '127.0.0.1'],
    'inside.test': ['10.0.0.5'],
    'meta.test': ['169.254.169.254'],
    'nothing.test': [],
  };
  const proxy = filteringProxy(async (host) => answers[host] ?? []);
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  t.after(() => proxy.close());
  const { port } = proxy.address() as AddressInfo;
  const plain = (path: string) =>
    new Promise<number>((resolve, reject) =>
      request({ host: '127.0.0.1', port, path }, (answer) => resolve(answer.statusCode ?? 0))
        .on('error', reject)
        .end(),
    );
  const tunnel = async (target: string) => {
    const socket = connect(port, '127.0.0.1');
    socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    const [data] = (await once(socket, 'data')) as [Buffer];
    socket.destroy();
    return data.toString().split(' ')[1];
  };
  for (const host of [...Object.keys(answers), '127.0.0.1:' + port, 'localhost']) {
    assert.equal(await plain(`http://${host}/`), 403, host);
    assert.equal(await tunnel(host.includes(':') ? host : host + ':443'), '403', host);
  }
  assert.equal(await plain('/health'), 403);
});

test('only the DevTools methods the agent needs pass, with only their own parameters', () => {
  const passes = (method: string, params: object = {}) => 'params' in checkCommand(method, params);
  assert.ok(passes('Page.navigate', { url: 'https://example.com' }));
  assert.ok(passes('Runtime.evaluate', { expression: '1', contextId: 3 }));
  assert.ok(passes('Target.createTarget', { url: 'about:blank' }));
  for (const [method, params] of [
    ['Browser.close'],
    ['Browser.getVersion'],
    ['Browser.setDownloadBehavior', { behavior: 'allow' }],
    ['Target.createTarget', { url: 'file:///' }],
    ['Target.attachToBrowserTarget'],
    ['Target.exposeDevToolsProtocol', { targetId: 'x' }],
    ['Page.navigate', { url: 'file:///etc/passwd' }],
    ['Page.navigate', { url: 'http://169.254.169.254/' }],
    ['Page.createIsolatedWorld', { frameId: 'f', grantUniveralAccess: true }],
    ['Runtime.evaluate', { expression: '1' }],
    ['Input.dispatchKeyEvent', { type: 'keyDown', commands: ['paste'] }],
    ['Network.getAllCookies'],
    ['DOM.setFileInputFiles'],
    ['IO.read'],
    ['constructor'],
    ['__proto__'],
  ] as const)
    assert.equal(passes(method, params ?? {}), false, method);
});

test('what the person typed is taken out of everything the agent gets', () => {
  const kept = new Private();
  for (const value of ['Zeb', 'Zebr', 'Zebra', 'Zebra Finch', 'abc']) kept.add(value);
  assert.deepEqual(
    kept.hide({
      url: 'https://x.test/?q=Zebra+Finch&r=Zebra%20Finch',
      lines: ['Hello ZEBRA\n finch!', 'abc stays, too short to tell apart'],
      n: 1,
    }),
    {
      url: 'https://x.test/?q=[typed by the person]&r=[typed by the person]',
      lines: ['Hello [typed by the person]!', 'abc stays, too short to tell apart'],
      n: 1,
    },
  );
});

test('the protocol survives whatever was typed', () => {
  const kept = new Private();
  kept.add('page');
  kept.add('beef');
  assert.deepEqual(kept.hide({ type: 'page', sessionId: 'BEEF01', title: 'beef page' }), {
    type: 'page',
    sessionId: 'BEEF01',
    title: '[typed by the person] [typed by the person]',
  });
});

test('a frame survives the trip', () => {
  const bytes = packFrame({ n: 70000, width: 1280, height: 720, jpeg: new Uint8Array([1, 2, 3]) });
  const frame = readFrame(bytes.buffer as ArrayBuffer);
  assert.deepEqual(
    [frame.n, frame.width, frame.height, [...frame.jpeg]],
    [70000, 1280, 720, [1, 2, 3]],
  );
});
