/** Supabase Storage, reached with the secret key that only the service has. */
import { cloud } from '../../../packages/sync/cloud.ts';
import { ServiceError } from '../../../packages/sync/service.ts';

export interface ObjectStore {
  /** Good for one upload of a name that does not exist yet. */
  uploadUrl(name: string): Promise<string>;
  downloadUrl(name: string): Promise<string>;
  /** Nothing means there is no such object. */
  size(name: string): Promise<number | undefined>;
  /** Names that do not exist are no failure. */
  remove(names: string[]): Promise<void>;
}

const bucket = 'documents';
const downloadSeconds = 300;

export function supabaseStore(secret: string, request: typeof fetch = fetch): ObjectStore {
  const failed = () => new ServiceError(502, 'The storage did not answer. Try again.');
  const path = (name: string) => name.split('/').map(encodeURIComponent).join('/');
  async function call(method: string, route: string, body?: unknown): Promise<Response> {
    return request(cloud.storage + route, {
      method,
      headers: {
        apikey: secret,
        Authorization: 'Bearer ' + secret,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    }).catch(() => {
      throw failed();
    });
  }
  async function signed(route: string, body: unknown, field: 'url' | 'signedURL') {
    const response = await call('POST', route, body);
    if (!response.ok) throw failed();
    const value = ((await response.json()) as Record<string, unknown>)[field];
    if (typeof value !== 'string' || !value.startsWith('/')) throw failed();
    return cloud.storage + value;
  }
  return {
    uploadUrl: (name) => signed(`/object/upload/sign/${bucket}/${path(name)}`, {}, 'url'),
    downloadUrl: (name) =>
      signed(`/object/sign/${bucket}/${path(name)}`, { expiresIn: downloadSeconds }, 'signedURL'),
    async size(name) {
      const response = await call('GET', `/object/info/${bucket}/${path(name)}`);
      if (response.status === 404 || response.status === 400) {
        const said = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        // Storage answers 400 with the real status inside for an object that is not there.
        if (response.status === 404 || String(said.statusCode) === '404') return undefined;
        throw failed();
      }
      if (!response.ok) throw failed();
      const { size } = (await response.json()) as Record<string, unknown>;
      if (typeof size !== 'number') throw failed();
      return size;
    },
    async remove(names) {
      const response = await call('DELETE', `/object/${bucket}`, { prefixes: names });
      if (!response.ok) throw failed();
    },
  };
}
