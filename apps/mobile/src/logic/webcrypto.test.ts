import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID, webcrypto } from 'node:crypto';
import { createCode, openKeys, type Keys } from '../../../../packages/sync/seal.js';
import { installCrypto, subtle } from './webcrypto.js';

/** Runs `work` the way Hermes would: only the phone's implementation is there. */
async function onPhone<T>(work: () => Promise<T>): Promise<T> {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'crypto')!;
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
  try {
    installCrypto(globalThis, {
      getRandomValues: (array) => webcrypto.getRandomValues(array),
      randomUUID,
    });
    assert.equal(globalThis.crypto.subtle as unknown, subtle);
    return await work();
  } finally {
    Object.defineProperty(globalThis, 'crypto', real);
  }
}

const value = {
  key: 'task:1',
  value: { title: 'Zażółć gęślą jaźń ✓', done: false, n: 'x'.repeat(5000) },
};

test('the phone derives the same keys and names as the desktop', async () => {
  const code = await createCode();
  const desktop = await openKeys(code);
  const name = await desktop.name('task:1');
  await onPhone(async () => {
    const phone = await openKeys(code);
    assert.equal(phone.proof, desktop.proof);
    assert.equal(await phone.name('task:1'), name);
  });
});

test('data sealed on one side opens on the other', async () => {
  const code = await onPhone(createCode);
  const desktop = await openKeys(code);
  const fromDesktop = await desktop.seal('record', value);
  let phone: Keys | undefined;
  const fromPhone = await onPhone(async () => {
    phone = await openKeys(code);
    assert.deepEqual(await phone.open('record', fromDesktop), value);
    return phone.seal('record', value);
  });
  assert.deepEqual(await desktop.open('record', fromPhone), value);
  await onPhone(async () => {
    await assert.rejects(phone!.open('another', fromDesktop));
  });
});

test('a changed byte is refused', async () => {
  const code = await createCode();
  const sealed = await (await openKeys(code)).seal('record', value);
  const changed = (sealed[20] === 'A' ? 'B' : 'A') + '';
  await onPhone(async () => {
    const phone = await openKeys(code);
    await assert.rejects(phone.open('record', sealed.slice(0, 20) + changed + sealed.slice(21)));
  });
});

test('digest matches Node and anything else is refused', async () => {
  const data = new TextEncoder().encode('maxelle');
  assert.deepEqual(
    new Uint8Array(await subtle.digest('SHA-256', data)),
    new Uint8Array(createHash('sha256').update(data).digest()),
  );
  await assert.rejects(subtle.digest('SHA-1', data));
  await assert.rejects(subtle.importKey('jwk', data, 'AES-GCM', false, []));
});

test('a complete Web Crypto is left alone', () => {
  const before = globalThis.crypto;
  installCrypto(globalThis, { getRandomValues: (array) => array, randomUUID });
  assert.equal(globalThis.crypto, before);
});
