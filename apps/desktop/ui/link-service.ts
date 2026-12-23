import {
  isObject,
  type ConnectorCatalogEntry,
  type InstalledIntegration,
} from '@maxelle/integrations/contracts';
import { decodeCatalog, decodeCheck, decodeInstall } from './integration-responses.js';

export type Request = (
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: Record<string, unknown>,
) => Promise<unknown>;

/** A server to connect: one the app knows, or an address the person picked. */
export interface Target {
  provider: string;
  name: string;
  url: string;
}
export type Credential =
  | { kind: 'none' }
  | { kind: 'key'; token: string }
  | { kind: 'sign-in'; clientId?: string; clientSecret?: string };

const pollMs = 1500;
const waitMs = 10 * 60_000;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const stopped = 'Stopped.';

const plain = (name: string) =>
  name
    .toLowerCase()
    .replace(/\b(?:mcp|server|integration|connector|app)\b/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '');

/** Finds services by the name people use: one for its own name, several for "Google" or "calendar". */
export function knownServices(
  catalog: readonly ConnectorCatalogEntry[],
  service: string,
): ConnectorCatalogEntry[] {
  const wanted = plain(service);
  const servers = catalog.filter((entry) => entry.kind === 'mcp');
  const exact = servers.find((entry) => plain(entry.name) === wanted || plain(entry.id) === wanted);
  if (exact) return [exact];
  if (wanted.length < 4) return [];
  return servers.filter(
    (entry) =>
      plain(entry.name).includes(wanted) || plain(entry.url.split('/')[2] ?? '').includes(wanted),
  );
}

export const catalogNow = async (request: Request) =>
  decodeCatalog(await request('GET', '/v1/integrations'));

/**
 * Installs a server, gets the person in and tests it. What did not work is taken away again,
 * unless it was there before.
 */
export async function linkService(
  request: Request,
  target: Target,
  credential: Credential,
  { waiting, cancelled }: { waiting(): void; cancelled(): boolean },
): Promise<{ record: InstalledIntegration; detail: string }> {
  const before = (await catalogNow(request)).integrations.find((item) =>
    target.provider === 'custom' ? item.url === target.url : item.provider === target.provider,
  );
  const id =
    before?.id ??
    (target.provider === 'custom' ? 'custom-' + crypto.randomUUID().slice(0, 12) : target.provider);
  const { integration: record } = decodeInstall(
    await request('POST', '/v1/integrations', {
      id,
      provider: target.provider,
      kind: 'mcp',
      name: before?.name ?? target.name,
      url: target.url,
      ...(credential.kind === 'key' ? { token: credential.token } : {}),
    }),
  );
  const path = '/v1/integrations/' + encodeURIComponent(id);
  try {
    if (credential.kind === 'sign-in') {
      // An old sign-in would look like the new one has already arrived.
      if (before?.hasToken)
        await request('POST', '/v1/integrations', {
          id,
          provider: target.provider,
          kind: 'mcp',
          name: before.name,
          url: target.url,
          token: '',
        });
      const { clientId, clientSecret } = credential;
      await request('POST', path + '/sign-in', clientId ? { clientId, clientSecret } : {});
      waiting();
      const until = Date.now() + waitMs;
      for (;;) {
        await pause(pollMs);
        if (cancelled()) throw new Error(stopped);
        const now = (await catalogNow(request)).integrations.find((item) => item.id === id);
        if (now?.hasToken) break;
        if (!now || Date.now() > until) throw new Error('Nobody finished signing in. Try again.');
      }
    }
    const check = decodeCheck(await request('POST', path + '/test', {}));
    if (!check.ok) throw new Error(check.detail);
    return { record, detail: check.detail };
  } catch (error) {
    if (!before) await request('DELETE', path).catch(() => {});
    throw error;
  }
}

/**
 * Installs a program the person approved and waits until it answers. Stopping or failing takes a
 * new one away again, which also ends its process.
 */
export async function linkProgram(
  request: Request,
  offer: string,
  settings: Record<string, string>,
  { starting, cancelled }: { starting(): void; cancelled(): boolean },
): Promise<string> {
  const answer = await request('POST', '/v1/integrations/program', { offer, settings });
  const { integration } = decodeInstall(answer);
  const path = '/v1/integrations/' + encodeURIComponent(integration.id);
  try {
    for (;;) {
      if (cancelled()) throw new Error(stopped);
      const check = decodeCheck(await request('POST', path + '/test', {}));
      if (cancelled()) throw new Error(stopped);
      if (check.ok) return check.detail;
      if (!check.starting) throw new Error(check.detail);
      starting();
      await pause(pollMs);
    }
  } catch (error) {
    if (!(isObject(answer) && answer.existed === true))
      await request('DELETE', path).catch(() => {});
    throw error;
  }
}
