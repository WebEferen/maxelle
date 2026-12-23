/**
 * For what arrives from outside while the computer is away. Anyone can close an envelope with the
 * public key; only the computer that made the pair opens it. Web Crypto only, like the rest here.
 */
type Bytes = Uint8Array<ArrayBuffer>;
const curve = { name: 'ECDH', namedCurve: 'P-256' } as const;
const text = new TextEncoder();
const pointLength = 65;

export const toText = (bytes: Uint8Array): string => {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 8192)
    binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
};
const toBytes = (value: string): Bytes =>
  Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

const importPoint = (point: Bytes) => crypto.subtle.importKey('raw', point, curve, false, []);

async function shared(mine: CryptoKey, other: Bytes, point: Bytes, use: 'encrypt' | 'decrypt') {
  const bits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: await importPoint(other) },
    mine,
    256,
  );
  const root = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: point, info: text.encode('maxelle/envelope') },
    root,
    { name: 'AES-GCM', length: 256 },
    false,
    [use],
  );
}

export interface EnvelopeKeys {
  /** Given to the service. */
  open: string;
  /** Never leaves the computer. */
  secret: JsonWebKey;
}
export async function envelopeKeys(): Promise<EnvelopeKeys> {
  const pair = await crypto.subtle.generateKey(curve, true, ['deriveBits']);
  return {
    open: toText(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))),
    secret: await crypto.subtle.exportKey('jwk', pair.privateKey),
  };
}

export async function validKey(open: string): Promise<boolean> {
  return importPoint(toBytes(open)).then(
    () => true,
    () => false,
  );
}

/** `name` is authenticated with the content, so one box's mail cannot be moved to another. */
export async function closeEnvelope(open: string, name: string, value: unknown): Promise<string> {
  const pair = await crypto.subtle.generateKey(curve, true, ['deriveBits']);
  const point = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const key = await shared(pair.privateKey, toBytes(open), point, 'encrypt');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: text.encode(name) },
    key,
    text.encode(JSON.stringify(value)),
  );
  const sealed = new Uint8Array(pointLength + 12 + body.byteLength);
  sealed.set(point);
  sealed.set(iv, pointLength);
  sealed.set(new Uint8Array(body), pointLength + 12);
  return toText(sealed);
}

export async function openEnvelope(
  secret: JsonWebKey,
  name: string,
  sealed: string,
): Promise<unknown> {
  const bytes = toBytes(sealed);
  const point = bytes.slice(0, pointLength);
  const mine = await crypto.subtle.importKey('jwk', secret, curve, false, ['deriveBits']);
  const key = await shared(mine, point, point, 'decrypt');
  const body = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: bytes.slice(pointLength, pointLength + 12),
      additionalData: text.encode(name),
    },
    key,
    bytes.slice(pointLength + 12),
  );
  return JSON.parse(new TextDecoder().decode(body)) as unknown;
}
