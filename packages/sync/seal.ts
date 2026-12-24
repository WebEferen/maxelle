/**
 * Everything that leaves the device is sealed here first. The service stores the result and has no
 * way to open it, so losing the sync code means losing the copy.
 * Web Crypto only, because the page on the phone opens the same data.
 */
const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const text = new TextEncoder();
type Bytes = Uint8Array<ArrayBuffer>;

export interface Keys {
  /** Proves to the service that two devices hold the same code, without revealing it. */
  proof: string;
  /** A name the service can match but not read. */
  name(key: string): Promise<string>;
  seal(name: string, value: unknown): Promise<string>;
  open(name: string, sealed: string): Promise<unknown>;
  /** The same for a piece of a file, which travels as bytes. */
  sealBytes(name: string, value: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>;
  openBytes(name: string, sealed: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>;
}

const encode = (bytes: Uint8Array): string => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
};
const decode = (value: string): Bytes =>
  Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

async function checksum(secret: Bytes): Promise<number> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', secret))[0]! & 31;
}

/** 160 random bits as 33 characters in groups. The last one catches typing mistakes. */
export async function createCode(): Promise<string> {
  const secret = crypto.getRandomValues(new Uint8Array(20));
  let bits = 0n;
  for (const byte of secret) bits = (bits << 8n) | BigInt(byte);
  let code = '';
  for (let index = 31; index >= 0; index--)
    code += alphabet[Number((bits >> BigInt(index * 5)) & 31n)];
  code += alphabet[await checksum(secret)];
  return code.match(/.{1,5}/g)!.join('-');
}

async function secretOf(code: string): Promise<Bytes> {
  const clean = code.toUpperCase().replace(/[\s-]/g, '').replaceAll('O', '0').replace(/[IL]/g, '1');
  const values = [...clean].map((letter) => alphabet.indexOf(letter));
  if (values.length !== 33 || values.includes(-1)) throw new Error('Check the sync code.');
  let bits = 0n;
  for (const value of values.slice(0, 32)) bits = (bits << 5n) | BigInt(value);
  const secret = new Uint8Array(20);
  for (let index = 19; index >= 0; index--, bits >>= 8n) secret[index] = Number(bits & 255n);
  if ((await checksum(secret)) !== values[32]) throw new Error('Check the sync code.');
  return secret;
}

export async function openKeys(code: string): Promise<Keys> {
  const root = await crypto.subtle.importKey('raw', await secretOf(code), 'HKDF', false, [
    'deriveBits',
  ]);
  const derive = async (purpose: string) =>
    new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: text.encode(purpose) },
        root,
        256,
      ),
    );
  const data = await crypto.subtle.importKey(
    'raw',
    await derive('maxelle/data'),
    'AES-GCM',
    false,
    ['encrypt', 'decrypt'],
  );
  const names = await crypto.subtle.importKey(
    'raw',
    await derive('maxelle/names'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  /** The name is authenticated with the value, so the service cannot swap two of them. */
  const sealBytes = async (name: string, value: Bytes): Promise<Bytes> => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const body = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: text.encode(name) },
      data,
      value,
    );
    const sealed = new Uint8Array(12 + body.byteLength);
    sealed.set(iv);
    sealed.set(new Uint8Array(body), 12);
    return sealed;
  };
  const openBytes = async (name: string, sealed: Bytes): Promise<Bytes> =>
    new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: sealed.slice(0, 12), additionalData: text.encode(name) },
        data,
        sealed.subarray(12),
      ),
    );
  return {
    sealBytes,
    openBytes,
    proof: encode(await derive('maxelle/proof')),
    name: async (key) =>
      encode(new Uint8Array(await crypto.subtle.sign('HMAC', names, text.encode(key)))),
    seal: async (name, value) => encode(await sealBytes(name, text.encode(JSON.stringify(value)))),
    open: async (name, sealed) =>
      JSON.parse(new TextDecoder().decode(await openBytes(name, decode(sealed)))) as unknown,
  };
}
