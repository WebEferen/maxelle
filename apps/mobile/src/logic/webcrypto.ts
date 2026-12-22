import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

/**
 * Hermes has no Web Crypto. This is the part of it that packages/sync/seal.ts calls, with the same
 * bytes in and out, so the desktop and the phone open each other's data. Anything else throws.
 */
export interface Randomness {
  getRandomValues<T extends Uint8Array>(array: T): T;
  randomUUID(): string;
}

interface Key {
  name: string;
  raw: Uint8Array;
}
type Algorithm = string | { name: string; [field: string]: unknown };

const nameOf = (algorithm: Algorithm) =>
  typeof algorithm === 'string' ? algorithm : algorithm.name;
const bytes = (value: unknown): Uint8Array => {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new Error('Expected bytes.');
};
const buffer = (value: Uint8Array): ArrayBuffer => value.slice().buffer as ArrayBuffer;
const expect = (algorithm: Algorithm, name: string) => {
  if (nameOf(algorithm) !== name) throw new Error('This encryption is not available here.');
};
const detail = (algorithm: Algorithm, field: string) =>
  typeof algorithm === 'string' ? undefined : algorithm[field];

export const subtle = {
  async digest(algorithm: Algorithm, data: unknown): Promise<ArrayBuffer> {
    expect(algorithm, 'SHA-256');
    return buffer(sha256(bytes(data)));
  },
  async importKey(
    format: string,
    data: unknown,
    algorithm: Algorithm,
    _extractable: boolean,
    _usages: string[],
  ): Promise<Key> {
    if (format !== 'raw') throw new Error('Only raw keys are available here.');
    return { name: nameOf(algorithm), raw: bytes(data).slice() };
  },
  async deriveBits(algorithm: Algorithm, key: Key, length: number): Promise<ArrayBuffer> {
    expect(algorithm, 'HKDF');
    if (detail(algorithm, 'hash') !== 'SHA-256' || key.name !== 'HKDF')
      throw new Error('This encryption is not available here.');
    return buffer(
      hkdf(
        sha256,
        key.raw,
        bytes(detail(algorithm, 'salt')),
        bytes(detail(algorithm, 'info')),
        length / 8,
      ),
    );
  },
  async sign(algorithm: Algorithm, key: Key, data: unknown): Promise<ArrayBuffer> {
    expect(algorithm, 'HMAC');
    expect(key.name, 'HMAC');
    return buffer(hmac(sha256, key.raw, bytes(data)));
  },
  async encrypt(algorithm: Algorithm, key: Key, data: unknown): Promise<ArrayBuffer> {
    return buffer(cipher(algorithm, key).encrypt(bytes(data)));
  },
  async decrypt(algorithm: Algorithm, key: Key, data: unknown): Promise<ArrayBuffer> {
    return buffer(cipher(algorithm, key).decrypt(bytes(data)));
  },
};

function cipher(algorithm: Algorithm, key: Key) {
  expect(algorithm, 'AES-GCM');
  expect(key.name, 'AES-GCM');
  const extra = detail(algorithm, 'additionalData');
  return gcm(
    key.raw,
    bytes(detail(algorithm, 'iv')),
    extra === undefined ? undefined : bytes(extra),
  );
}

/** Fills in what is missing and leaves a real Web Crypto alone. */
export function installCrypto(target: object, randomness: Randomness): void {
  const present = (target as { crypto?: Partial<Randomness> & { subtle?: unknown } }).crypto;
  if (present?.subtle && present.getRandomValues && present.randomUUID) return;
  Object.defineProperty(target, 'crypto', {
    configurable: true,
    value: {
      subtle: present?.subtle ?? subtle,
      getRandomValues: <T extends Uint8Array>(array: T) => randomness.getRandomValues(array),
      randomUUID: () => randomness.randomUUID(),
    },
  });
}
