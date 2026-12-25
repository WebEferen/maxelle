import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { checkUrl } from './catalog.js';
import { isObject, type Access, type IntegrationRecord } from './contracts.js';
import { ApiError } from './errors.js';
import { publicFetch } from './mcp.js';

type Source = Pick<IntegrationRecord, 'id' | 'url'>;
export interface OwnApp {
  clientId: string;
  clientSecret: string;
}
/** What the vault keeps for a connection that was signed in to. */
interface Signed {
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  /** Milliseconds, when the access token stops working. */
  expires?: number;
}
export interface SignInStore {
  read(source: Source): string | undefined;
  write(source: Source, value: string): void;
}
interface Attempt {
  source: Source;
  provider: OAuthClientProvider;
  ends: number;
  scope?: string;
}

const mark = 'sign-in:';
const attemptMs = 10 * 60_000;
const early = 60_000;

/** Metadata and token endpoints differ per vendor, but they are held to the same rules. */
const vendorFetch = (deadline: AbortSignal): FetchLike =>
  publicFetch(deadline, (url) => void checkUrl(url.origin + url.pathname));

export function openInBrowser(url: URL): void {
  if (url.protocol !== 'https:') throw new ApiError(502, 'The sign-in page is not secure.');
  const [command, args] =
    process.platform === 'darwin'
      ? (['/usr/bin/open', [url.href]] as const)
      : process.platform === 'win32'
        ? (['rundll32.exe', ['url.dll,FileProtocolHandler', url.href]] as const)
        : (['xdg-open', [url.href]] as const);
  spawn(command, args, { stdio: 'ignore', detached: true })
    .on('error', () => {})
    .unref();
}

function decodeSigned(value: string | undefined): Signed {
  if (!value?.startsWith(mark)) return {};
  const signed: unknown = JSON.parse(value.slice(mark.length));
  return isObject(signed) ? signed : {};
}

const library = () => import('@modelcontextprotocol/sdk/client/auth.js');

/** Asks the server without any credential, the way a client does before signing in. */
export async function accessOf(
  url: string,
  fetchFor: (deadline: AbortSignal) => FetchLike = vendorFetch,
): Promise<Access> {
  const deadline = AbortSignal.timeout(15000);
  const fetchFn = fetchFor(deadline);
  let response: Response;
  try {
    response = await fetchFn(checkUrl(url), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'maxelle-desktop', version: '0.1.0' },
        },
      }),
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, 'Nothing answers at this address.');
  }
  await response.body?.cancel();
  if (response.ok) return 'open';
  if (response.status !== 401 && response.status !== 403)
    throw new ApiError(502, 'There is no MCP server at this address.');
  const { discoverOAuthServerInfo, extractWWWAuthenticateParams } = await library();
  try {
    const { authorizationServerMetadata: vendor } = await discoverOAuthServerInfo(url, {
      resourceMetadataUrl: extractWWWAuthenticateParams(response).resourceMetadataUrl,
      fetchFn,
    });
    if (!vendor) return 'key';
    return vendor.registration_endpoint ? 'sign-in' : 'own-app';
  } catch {
    return 'key';
  }
}

export function createSignIns(
  store: SignInStore,
  {
    callback,
    openPage = openInBrowser,
    fetchFor = vendorFetch,
    share,
  }: {
    callback: () => string;
    openPage?: (url: URL) => void;
    fetchFor?: (deadline: AbortSignal) => FetchLike;
    /** For sign-ins that the cloud uses too. */
    share?: {
      fresh(source: Source): Promise<void>;
      renew(source: Source, valid: () => boolean, work: () => Promise<void>): Promise<void>;
    };
  },
) {
  const attempts = new Map<string, Attempt>();
  /** A renewal token often works once, so two callers share one renewal. */
  const renewals = new Map<string, Promise<string | undefined>>();

  function save(source: Source, change: Signed) {
    const next = { ...decodeSigned(store.read(source)), ...change };
    store.write(source, mark + JSON.stringify(next));
  }

  function providerFor(source: Source, own?: OwnApp, scope?: string): OAuthClientProvider {
    const state = randomBytes(24).toString('base64url');
    let verifier = '';
    // Nothing is stored before the person has really signed in.
    let client: OAuthClientInformationMixed | undefined = own
      ? { client_id: own.clientId, client_secret: own.clientSecret }
      : decodeSigned(store.read(source)).client;
    const provider: OAuthClientProvider = {
      redirectUrl: callback(),
      clientMetadata: {
        client_name: 'Maxelle',
        redirect_uris: [callback()],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        ...(scope ? { scope } : {}),
      },
      state: () => state,
      clientInformation: () => client,
      saveClientInformation: (value) => {
        client = value;
      },
      tokens: () => decodeSigned(store.read(source)).tokens,
      saveTokens: (tokens) =>
        save(source, {
          client,
          tokens,
          expires: Date.now() + (tokens.expires_in ?? 3600) * 1000,
        }),
      redirectToAuthorization: (url) => {
        for (const [key, attempt] of attempts)
          if (attempt.source.id === source.id || attempt.ends < Date.now()) attempts.delete(key);
        // Google gives a lasting sign-in only when asked for one.
        if (url.hostname === 'accounts.google.com') {
          url.searchParams.set('access_type', 'offline');
          url.searchParams.set('prompt', 'consent');
        }
        attempts.set(state, { source, provider, ends: Date.now() + attemptMs, scope });
        openPage(url);
      },
      saveCodeVerifier: (value) => {
        verifier = value;
      },
      codeVerifier: () => verifier,
    };
    return provider;
  }

  return {
    /** Opens the vendor's own page. The rest happens there. */
    async start(source: Source, own?: OwnApp, scope?: string): Promise<void> {
      const { auth } = await library();
      const fresh = providerFor(source, own, scope);
      try {
        await auth(
          { ...fresh, tokens: () => undefined },
          { serverUrl: source.url, scope, fetchFn: fetchFor(AbortSignal.timeout(20000)) },
        );
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError(502, 'This service did not let Maxelle start signing in.');
      }
    },
    /** The vendor sends the person back here. Returns the connection that is ready. */
    async finish(query: URLSearchParams): Promise<Source> {
      const state = query.get('state') ?? '';
      const attempt = attempts.get(state);
      attempts.delete(state);
      if (!attempt || attempt.ends < Date.now())
        throw new ApiError(400, 'This sign-in is no longer waiting. Start again in Maxelle.');
      const code = query.get('code');
      if (!code) throw new ApiError(400, 'Signing in was cancelled.');
      const { auth } = await library();
      try {
        await auth(attempt.provider, {
          serverUrl: attempt.source.url,
          authorizationCode: code,
          scope: attempt.scope,
          fetchFn: fetchFor(AbortSignal.timeout(20000)),
        });
      } catch {
        throw new ApiError(502, 'The service did not accept this sign-in. Try again in Maxelle.');
      }
      return attempt.source;
    },
    /** The credential to send now. Renews a sign-in that is about to end. */
    credential(source: Source): Promise<string | undefined> {
      const running = renewals.get(source.id);
      if (running) return running;
      const work = current(source).finally(() => renewals.delete(source.id));
      renewals.set(source.id, work);
      return work;
    },
  };

  async function current(source: Source): Promise<string | undefined> {
    await share?.fresh(source);
    const saved = store.read(source);
    if (!saved?.startsWith(mark)) return saved;
    const valid = () => {
      const { tokens, expires = 0 } = decodeSigned(store.read(source));
      return expires - early > Date.now() || !tokens?.refresh_token;
    };
    if (!valid()) await (share?.renew(source, valid, () => renew(source)) ?? renew(source));
    return decodeSigned(store.read(source)).tokens?.access_token;
  }

  async function renew(source: Source): Promise<void> {
    const { client } = decodeSigned(store.read(source));
    const { auth } = await library();
    const provider = providerFor(source);
    const again = () => {
      throw new ApiError(401, 'Sign in to this service again.');
    };
    try {
      await auth(
        {
          ...provider,
          clientInformation: () => client,
          redirectToAuthorization: again,
        },
        { serverUrl: source.url, fetchFn: fetchFor(AbortSignal.timeout(20000)) },
      );
    } catch {
      again();
    }
  }
}
export type SignIns = ReturnType<typeof createSignIns>;
