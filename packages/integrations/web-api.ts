import { ApiError } from './errors.js';
import { publicFetch } from './mcp.js';

export type Net = (url: string, init: RequestInit) => Promise<Response>;

const hosts = new Set(['api.x.com', 'api.producthunt.com']);
export const webNet: Net = (url, init) =>
  publicFetch(AbortSignal.timeout(30_000), (target) => {
    if (target.protocol !== 'https:' || !hosts.has(target.hostname))
      throw new ApiError(400, 'This address is not allowed.');
  })(url, init);

/** The request never left this computer, so sending it again cannot do the same thing twice. */
export const neverSent = (error: unknown): boolean =>
  ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETDOWN', 'ENETUNREACH', 'EHOSTUNREACH'].includes(
    String((error as { code?: unknown } | null)?.code),
  );
