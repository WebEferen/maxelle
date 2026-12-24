/**
 * For the owner, against the hosted project: `node scripts/storage-check.ts` with
 * SUPABASE_SECRET_KEY and SUPABASE_PUBLISHABLE_KEY set. It writes one small object under `check/`,
 * removes it, and prints pass or fail lines only, never an address or a key.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { supabaseStore } from '../apps/landing/server/storage.ts';
import { cloud } from '../packages/sync/cloud.ts';

export interface Check {
  name: string;
  passed: boolean;
}

/** The size of a 50 MB document once sealed, as the migration gives it to the bucket. */
const bucketLimit = 52_430_200;

export async function checkStorage(
  secret: string,
  publishable: string,
  request: typeof fetch = fetch,
): Promise<Check[]> {
  const checks: Check[] = [];
  const limited: typeof fetch = (input, init) =>
    request(input, { signal: AbortSignal.timeout(15_000), ...init });
  const store = supabaseStore(secret, limited);
  const name = 'check/' + randomUUID();
  const planted = 'check/' + randomUUID();
  const data = new Uint8Array(randomBytes(64));
  const check = async (label: string, work: () => Promise<boolean>) => {
    // An error could carry an address, so only the outcome is kept.
    const passed = await work().catch(() => false);
    checks.push({ name: label, passed });
  };
  const stream = (bytes: Uint8Array) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });
  /** The same request the app makes: a raw, streamed body with its length. */
  const put = (url: string, bytes: Uint8Array) =>
    limited(url, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(bytes.length),
      },
      body: stream(bytes),
      duplex: 'half',
      redirect: 'error',
    } as RequestInit);
  const bytesOf = async (response: Response) => Buffer.from(await response.arrayBuffer());
  const stored = async (range?: string) => {
    const response = await limited(await store.downloadUrl(name), {
      ...(range ? { headers: { Range: range } } : {}),
    });
    return { status: response.status, body: await bytesOf(response) };
  };

  let upload = '';
  try {
    await check('the secret key reads the bucket, which is private and limited', async () => {
      const response = await limited(cloud.storage + '/bucket/documents', {
        headers: { apikey: secret, Authorization: 'Bearer ' + secret },
      });
      const bucket = (await response.json()) as Record<string, unknown>;
      return response.ok && bucket.public === false && bucket.file_size_limit === bucketLimit;
    });
    await check('an object that is not there is reported as missing', async () => {
      return (await store.size(name)) === undefined;
    });
    await check('an upload address is signed and points at the expected host', async () => {
      upload = await store.uploadUrl(name);
      return new URL(upload).origin === new URL(cloud.storage).origin;
    });
    await check('the upload address takes a raw streamed PUT', async () => {
      return (await put(upload, data)).ok;
    });
    await check('the size of the object is reported', async () => {
      return (await store.size(name)) === data.length;
    });
    await check('a download address returns the same bytes', async () => {
      const answer = await stored();
      return answer.status === 200 && answer.body.equals(data);
    });
    await check('a download can go on from a byte', async () => {
      const answer = await stored('bytes=16-');
      return answer.status === 206 && answer.body.equals(data.subarray(16));
    });
    await check('a second write to the same name is refused', async () => {
      const second = await put(upload, new Uint8Array(randomBytes(32)));
      return !second.ok && (await stored()).body.equals(data);
    });

    const anyone = { apikey: publishable, Authorization: 'Bearer ' + publishable };
    /** A refusal counts, a server error or no answer does not. */
    const refused = async (route: string, init: RequestInit = {}) => {
      const response = await limited(cloud.storage + route, { headers: anyone, ...init });
      await response.body?.cancel();
      return response.status >= 400 && response.status < 500;
    };
    const json = (method: string, body: unknown): RequestInit => ({
      method,
      headers: { ...anyone, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    await check('the publishable key is one the project accepts', async () => {
      const response = await limited(cloud.auth + '/settings', {
        headers: { apikey: publishable },
      });
      await response.body?.cancel();
      return response.ok;
    });
    await check('the publishable key cannot see the bucket', () => refused('/bucket/documents'));
    await check('the publishable key lists nothing', async () => {
      const response = await limited(
        cloud.storage + '/object/list/documents',
        json('POST', { prefix: 'check', limit: 100 }),
      );
      if (response.status >= 400 && response.status < 500) return true;
      const listed = (await response.json()) as unknown;
      return response.ok && Array.isArray(listed) && listed.length === 0;
    });
    await check('the publishable key cannot read the object', async () => {
      return (
        (await refused('/object/documents/' + name)) &&
        (await refused('/object/authenticated/documents/' + name))
      );
    });
    await check('the object has no public address', () =>
      refused('/object/public/documents/' + name, { headers: {} }),
    );
    await check('the publishable key cannot sign addresses', async () => {
      return (
        (await refused('/object/sign/documents/' + name, json('POST', { expiresIn: 60 }))) &&
        (await refused('/object/upload/sign/documents/' + planted, json('POST', {})))
      );
    });
    await check('the publishable key cannot write', async () => {
      await refused('/object/documents/' + planted, {
        method: 'POST',
        headers: { ...anyone, 'Content-Type': 'application/octet-stream' },
        body: data,
      });
      return (await store.size(planted)) === undefined;
    });
    await check('the publishable key cannot delete', async () => {
      await refused('/object/documents', json('DELETE', { prefixes: [name] }));
      return (await store.size(name)) === data.length;
    });
  } finally {
    await check('the test objects are removed', async () => {
      await store.remove([name, planted]);
      return (await store.size(name)) === undefined && (await store.size(planted)) === undefined;
    });
  }
  return checks;
}

async function main(): Promise<void> {
  const secret = process.env.SUPABASE_SECRET_KEY;
  const publishable = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!secret || !publishable) {
    console.log('fail: SUPABASE_SECRET_KEY and SUPABASE_PUBLISHABLE_KEY are needed');
    process.exitCode = 1;
    return;
  }
  const checks = await checkStorage(secret, publishable);
  for (const { name, passed } of checks) console.log(`${passed ? 'pass' : 'fail'}: ${name}`);
  if (checks.some(({ passed }) => !passed)) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
