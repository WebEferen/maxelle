import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  isObject,
  type JsonObject,
  type ConnectorDefinition,
  type ConnectorGateway,
  type IntegrationRecord,
  type FoundProgram,
  type InstalledIntegration,
  type Program,
} from './contracts.js';
import { createHash, timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Vault } from './vault.js';
import { ApiError, createConnectorRegistry } from './catalog.js';
export { ApiError };
import { openStore } from './store.js';
import { mcpOperation, openMcpClient, type McpFactory, type TransportFactory } from './mcp.js';
import type { ScriptRunner } from './apple.js';
import { createCalendarSync } from './calendar.js';
import { asksItself, createGoogleActs } from './google-act.js';
import { actCall, changeCall, ownSite, pageOf } from './acts.js';
import { createGateway, mcpManifest } from './gateway.js';
import { createShared, type SharedService } from './shared.js';
import { accessOf, createSignIns } from './sign-in.js';
import { googleApp, hasGoogleApp } from './google-app.js';
import { searchDirectory, type DirectoryProgram } from './directory.js';
import { commandOf, createPrograms, installPages, type ProgramsOptions } from './local.js';
import { createSocial } from './social.js';
import type { Net } from './web-api.js';

/** Vendor sign-in, handled by the runtime. No credential passes through these calls. */
export interface AccountControl {
  statuses(): Promise<unknown>;
  limits(): Promise<object | undefined>;
  login(provider: 'codex-sdk' | 'claude-sdk'): Promise<void>;
  use?(provider: 'codex-sdk' | 'claude-sdk'): Promise<void>;
  cancel(provider: 'codex-sdk' | 'claude-sdk'): Promise<void>;
  logout(provider: 'codex-sdk' | 'claude-sdk'): Promise<void>;
}
/** Tasks that act in a browser or in other apps. One runs at a time. */
export interface ControlEndpoints {
  start(input: JsonObject): Promise<{ id: string }>;
  status(id: string): object;
  answer(id: string, ask: string, allowed: boolean): void;
  stop(id: string): void;
}
export interface AccountParts {
  vault: Vault;
  /** False when secrets would be gone after a restart. */
  durable: boolean;
  callback: () => string;
  files?: FileStore | undefined;
  hooks: HookParts;
  /** Signed out, or the copy was deleted: what only the account brought here goes. */
  forgot?: () => void;
}
/** Webhooks that arrive through maxelle.ai while no address of this computer is public. */
export interface HookParts {
  /** Changes when a webhook is removed and added again, so its old address stops working. */
  list(): { id: string; mark: string }[];
  receive(id: string, headers: Record<string, string>, raw: Buffer): Promise<void>;
}
/** The person's own Maxelle account. */
export interface PersonalAccount {
  status(): object;
  act(step: string, body: JsonObject): Promise<unknown>;
  /** False when the sign-in belongs to a connection and not to this account. */
  finish(query: URLSearchParams): Promise<boolean>;
  /** Tells maxelle.ai about new and removed webhooks, and takes what waits there. */
  tendHooks(): Promise<void>;
  /** What sharing a sign-in with the cloud needs of the account. */
  shared?: SharedService;
  /** The public address of a webhook, once this computer is signed in. */
  hookAddress(id: string, mark: string): string | undefined;
  /** The parcels of visited places. The cloud worker has none. */
  visits?: VisitService;
}
interface VisitService {
  computer(): string | undefined;
  ask(body: object): Promise<unknown>;
}
/** Visited places the paired phones send here. */
interface VisitEndpoints {
  view(): object;
  refresh(force?: boolean): Promise<void>;
  stop(id: unknown): Promise<object>;
  allow(id: unknown): Promise<object>;
  forget(id: unknown): void;
  wipe(): void;
}
export interface ServerOptions {
  control?: ControlEndpoints;
  /** Work on a folder a person picked for a chat. */
  folders?: { act(step: string, body: JsonObject): Promise<unknown> };
  /** Projects with code: their folders here and what GitHub knows about them. */
  code?: (parts: { vault: Vault }) => {
    act(step: string, body: JsonObject): Promise<unknown>;
    close(): Promise<void>;
  };
  /** The person's computer in the cloud. */
  cloud?: {
    act(step: string, body: JsonObject): Promise<unknown>;
    phones?(source: CloudPhones): void;
    phonesChanged?(): void;
  };
  listModels?: (input: JsonObject) => Promise<unknown>;
  accounts?: AccountControl;
  modelReply?: (input: JsonObject, stop?: AbortSignal) => Promise<unknown>;
  assist?: (
    input: JsonObject,
    connectors: ConnectorGateway,
    onText: (text: string) => void,
    onThought: (text: string) => void,
    stop?: AbortSignal,
  ) => Promise<unknown>;
  host?: string;
  port?: number;
  dataDir?: string;
  createMcpClient?: McpFactory;
  googleTransport?: TransportFactory;
  connectorManifests?: readonly ConnectorDefinition[];
  /** 32 bytes from the system credential store. Without them secrets stay in memory. */
  vaultKey?: Buffer;
  account?: (parts: AccountParts) => PersonalAccount;
  assistants?: (parts: { vault: Vault; dataDir: string }) => AssistantEndpoints;
  /** Model providers the person added. */
  providers?: (parts: { vault: Vault; dataDir: string }) => ProviderEndpoints;
  /** Phones that may approve from afar. Their secrets stay in the vault. */
  approvals?: (parts: { vault: Vault; durable: boolean }) => ApprovalEndpoints;
  visits?: (parts: {
    vault: Vault;
    durable: boolean;
    phones: () => { id: string; name: string; secret: string }[];
    service: () => VisitService | undefined;
  }) => VisitEndpoints;
  watch?: PhoneWatch;
  files?: FileStore;
  voice?: LocalVoice;
  programs?: ProgramsOptions;
  directory?: typeof searchDirectory;
  /** Stands in for osascript where the calendar is synced. */
  calendarRunner?: ScriptRunner;
  /** Stands in for X and Product Hunt in tests. */
  social?: { net?: Net; now?: () => number; openPage?: (url: URL) => void; everyMs?: number };
}
type ApprovalEndpoints = { view(): object } & Record<
  'add' | 'remove' | 'allow' | 'marks' | 'check' | 'use',
  (body: JsonObject) => object
> &
  CloudPhones &
  LivePhones & { visitPhones(): { id: string; name: string; secret: string }[] };
/** Which phones may see this computer. */
interface LivePhones {
  watcher(
    computer: string,
    asking: unknown,
  ): Promise<
    { phone: { id: string; name: string }; scope: 'window' | 'screen'; key: string } | undefined
  >;
}
/** A phone that watches this computer. */
interface PhoneWatch {
  phones(from: LivePhones): void;
  view(): object | undefined;
  /** The person at this computer ends it. */
  stop(): Promise<void>;
  /** What the phone may see changed, so it has to ask again. */
  close(): Promise<void>;
}
/** Which phones may see the cloud computer. */
interface CloudPhones {
  cloudKeys(): Promise<{ computer: string; keys: string[] } | undefined>;
  cloudOwed(): boolean;
  cloudTold(): void;
}
/** Other assistants on this computer. Their replies are data and never reach a tool here. */
interface AssistantEndpoints {
  list(): Promise<object[]>;
  connect(id: string, input: JsonObject): Promise<void>;
  disconnect(id: string): void;
  reply(
    id: string,
    input: JsonObject,
    stop: AbortSignal,
    onText: (text: string) => void,
  ): Promise<object>;
  close?(): void;
}
interface ProviderEndpoints {
  list(): object;
  save(input: JsonObject): Promise<object>;
  remove(id: string): void;
}
/** Speech on this computer. */
interface LocalVoice {
  wake(input: JsonObject): Promise<object>;
  hear(input: JsonObject): Promise<object>;
  say(input: JsonObject): Promise<object>;
  /** A call with the cloud voice. */
  live?(input: JsonObject): Promise<unknown>;
}
interface FileStore {
  locate(id: string): Promise<{ name: string; path: string }>;
  scratch(key: string): Promise<string>;
  adopt(
    name: string,
    path: string,
    id?: string,
  ): Promise<{ id: string; name: string; size: number }>;
  save(input: JsonObject): Promise<object>;
  read(id: string): Promise<object>;
  look(id: string): Promise<object>;
  show(id: string, how: 'open' | 'reveal'): Promise<void>;
  remove(id: string): Promise<void>;
  attach(input: JsonObject): Promise<JsonObject>;
}
export interface RunningServer {
  readonly server: Server;
  readonly address: AddressInfo;
  close(): Promise<void>;
}

function send(res: ServerResponse, status: number, value: unknown): void {
  if (res.destroyed) return;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(value));
}
/** Only texts written in this file and in sign-in.ts get here. */
function page(res: ServerResponse, text: string): void {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
  });
  res.end(
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>Maxelle</title><body style="display:grid;place-items:center;min-height:90vh;margin:0 24px;background:#111;color:#ededed;font:500 20px system-ui;text-align:center"><p>${text}</p></body></html>`,
  );
}
function eq(a: string, b: string): boolean {
  return timingSafeEqual(
    createHash('sha256').update(a).digest(),
    createHash('sha256').update(b).digest(),
  );
}
function asObject(raw: Buffer): JsonObject {
  let value: unknown;
  try {
    value = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new ApiError(400, 'Invalid JSON.');
  }
  if (!isObject(value)) throw new ApiError(400, 'Expected a JSON object.');
  return value;
}
/** The form that stood at each place, and the words beside it. */
function placed(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length <= 500 &&
    value.every(
      (place) =>
        isObject(place) &&
        Object.keys(place).length === 3 &&
        typeof place.form === 'string' &&
        place.form.length > 0 &&
        place.form.length <= 500 &&
        [place.before, place.after].every((side) => typeof side === 'string' && side.length <= 24),
    )
  );
}
/** Which real value each replacement of one document stands for. */
function hiddenTable(value: unknown): string {
  const text = (entry: unknown, most: number) =>
    typeof entry === 'string' && entry.length > 0 && entry.length <= most;
  if (
    !Array.isArray(value) ||
    value.length > 5000 ||
    !value.every(
      (entry) =>
        isObject(entry) &&
        Object.keys(entry).every((key) => ['replacement', 'value', 'places'].includes(key)) &&
        text(entry.replacement, 40) &&
        text(entry.value, 500) &&
        (entry.places === undefined || placed(entry.places)),
    )
  )
    throw new ApiError(400, 'Invalid table of hidden values.');
  return JSON.stringify(value);
}
async function modelResult(work: () => Promise<unknown>): Promise<JsonObject> {
  let result: unknown;
  try {
    result = await work();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const status = Number(isObject(error) ? error.status : undefined);
    throw new ApiError(
      [400, 401, 403, 429, 503, 504].includes(status) ? status : 502,
      'Model request failed. Check the selected model and runtime configuration.',
    );
  }
  if (!isObject(result) || typeof result.text !== 'string' || !result.text.trim())
    throw new ApiError(502, 'The model returned an empty reply.');
  return result;
}
async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? ''))
    throw new ApiError(415, 'Use application/json.');
  if (Number(req.headers['content-length'] ?? 0) > limit)
    throw new ApiError(413, 'Request is too large.');
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const value of req) {
    const chunk: unknown = value;
    if (!Buffer.isBuffer(chunk)) throw new ApiError(400, 'Invalid request body.');
    total += chunk.length;
    if (total > limit) throw new ApiError(413, 'Request is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

const starting = 'Downloading and starting. The first time can take a few minutes.';
/** How long one request waits for a program before saying it is still starting. */
const startingWait = 1500;
const toolWait = 15_000;

/** Only the settings the program asked for, each within its limits. Values never reach an error. */
function enteredSettings(program: Program, value: unknown): Record<string, string> {
  const given = value ?? {};
  if (
    !isObject(given) ||
    Object.keys(given).some((k) => !program.settings.some((s) => s.name === k))
  )
    throw new ApiError(400, 'This program did not ask for that setting.');
  const entered: Record<string, string> = {};
  for (const { name, required, choices } of program.settings) {
    const text = Object.hasOwn(given, name) ? given[name] : '';
    if (
      typeof text !== 'string' ||
      text.length > 4096 ||
      /[\x00-\x1f\x7f]/.test(text) ||
      (text && choices.length && !choices.includes(text))
    )
      throw new ApiError(400, `The setting ${name} is not valid.`);
    if (required && !text) throw new ApiError(400, `Enter the setting ${name}.`);
    if (text) entered[name] = text;
  }
  return entered;
}

const maxWorkspace = 32 * 1024 * 1024;
const draftId = /^[0-9a-f-]{36}$/;

export async function startServer({
  modelReply,
  assist,
  listModels,
  accounts,
  control,
  folders,
  code: openCode,
  cloud,
  host = '127.0.0.1',
  port = 47831,
  dataDir = process.env.MAXELLE_INTEGRATIONS_DIR || join(homedir(), '.maxelle', 'integrations'),
  createMcpClient,
  googleTransport,
  connectorManifests,
  vaultKey,
  account: openAccount,
  assistants: openAssistants,
  providers: openProviders,
  approvals: openApprovals,
  visits: openVisits,
  watch,
  files,
  voice,
  programs: programOptions,
  directory = searchDirectory,
  social: socialOptions,
  calendarRunner,
}: ServerOptions = {}): Promise<RunningServer> {
  if (!['127.0.0.1', '::1'].includes(host))
    throw new Error('The local control service only binds to loopback.');
  const registry = createConnectorRegistry(connectorManifests);
  const store = openStore(dataDir, registry, vaultKey);
  const assistants = openAssistants?.({ vault: store.vault, dataDir });
  const providers = openProviders?.({ vault: store.vault, dataDir });
  const code = openCode?.({ vault: store.vault });
  // Replies that can still be stopped, under their draft id.
  const stops = new Map<string, AbortController>();
  const googleActs = createGoogleActs(googleTransport);
  const callback = () => {
    const at = server.address();
    return `http://127.0.0.1:${at && typeof at === 'object' ? at.port : port}/oauth/callback`;
  };
  const social = createSocial({
    ...socialOptions,
    dir: dataDir,
    sources: () =>
      store.list().filter((item) => registry.get(item.provider) && builtIn(item.provider)),
    read: store.secret,
    write: store.keepSecret,
    callback,
    files,
  });
  const builtIn = (provider: string) => {
    const manifest = registry.get(provider);
    return manifest?.kind === 'mcp' && !!manifest.builtin;
  };
  const builtInClient =
    (id: string): McpFactory =>
    async (_source, token) =>
      social.connection(store.get(id), token);
  const credentialOf = (source: IntegrationRecord) =>
    builtIn(source.provider) ? social.credential(source) : signIns.credential(source);
  let visits: VisitEndpoints | undefined;
  const personal = openAccount?.({
    vault: store.vault,
    durable: vaultKey?.length === 32,
    callback,
    files,
    forgot: () => visits?.wipe(),
    hooks: {
      list: () =>
        store
          .list()
          .filter(({ kind }) => kind !== 'mcp')
          .map(({ id }) => ({ id, mark: store.get(id).nonce })),
      async receive(id, headers, raw) {
        await deliver(id, headers, raw);
      },
    },
  });
  const shared = personal?.shared && createShared({ store, registry, service: personal.shared });
  const signIns = createSignIns(
    { read: store.secret, write: store.keepSecret },
    { callback, ...(shared ? { share: shared } : {}) },
  );
  /** Leaving takes the sign-ins back first, while the service still knows this computer. */
  const goes = ['work-off', 'leave', 'erase', 'delete'];
  const approvals = openApprovals?.({ vault: store.vault, durable: vaultKey?.length === 32 });
  if (approvals) {
    cloud?.phones?.(approvals);
    watch?.phones(approvals);
  }
  // Never in the cloud: its account has no way to the parcels.
  if (approvals && !personal?.shared?.worker)
    visits = openVisits?.({
      vault: store.vault,
      durable: vaultKey?.length === 32,
      phones: () => approvals.visitPhones(),
      service: () => personal?.visits,
    });
  const present = (record: InstalledIntegration): InstalledIntegration => {
    if (record.kind === 'mcp') {
      const cloud = shared?.view(store.get(record.id));
      return cloud ? { ...record, cloud } : record;
    }
    const webhookUrl = personal?.hookAddress(record.id, store.get(record.id).nonce);
    return webhookUrl ? { ...record, webhookUrl } : record;
  };
  /** One way in for every delivery. The connector checks the signature before anything is kept. */
  async function deliver(id: string, headers: IncomingHttpHeaders, raw: Buffer): Promise<boolean> {
    const source = store.get(id);
    const driver = registry.get(source.provider);
    if (!driver || driver.kind === 'mcp' || source.kind === 'mcp')
      throw new ApiError(404, 'Webhook does not exist.');
    const delivery: unknown = await driver.verifyAndNormalize({
      raw,
      headers,
      signingSecret: store.signingSecret(source),
    });
    if (!isObject(delivery) || !isObject(delivery.details))
      throw new ApiError(400, 'Invalid normalized event.');
    const { deliveryId, details } = delivery;
    if (
      typeof deliveryId !== 'string' ||
      !deliveryId ||
      deliveryId.length > 100 ||
      typeof details?.summary !== 'string' ||
      typeof details.type !== 'string' ||
      (details.action !== undefined && typeof details.action !== 'string') ||
      (details.repository !== undefined && typeof details.repository !== 'string') ||
      JSON.stringify(details).length > 4096
    )
      throw new ApiError(400, 'Invalid normalized event.');
    return store.receive(source, deliveryId, raw, {
      type: details.type,
      summary: details.summary,
      action: details.action ?? '',
      repository: details.repository ?? '',
    });
  }
  const programs = createPrograms(join(dataDir, 'programs'), programOptions);
  const programClient =
    (id: string, ms = toolWait): McpFactory =>
    () =>
      programs.connection(id, store.program(id), ms);
  /** What the directory showed. A program can be installed only from here. */
  const offers = new Map<string, { program: Program; name: string }>();
  function offered({ name, description, ...program }: DirectoryProgram): FoundProgram {
    const offer = createHash('sha256').update(JSON.stringify(program)).digest('hex').slice(0, 32);
    offers.delete(offer);
    offers.set(offer, { program, name });
    for (const old of offers.keys()) {
      if (offers.size <= 200) break;
      offers.delete(old);
    }
    return {
      ...program,
      offer,
      name,
      description,
      command: commandOf(program).join(' '),
      ...(programs.runner(program.registry) ? {} : { missing: installPages[program.registry] }),
    };
  }
  const gateway = createGateway(
    store,
    registry,
    credentialOf,
    createMcpClient,
    programClient,
    (id) => (builtIn(store.get(id).provider) ? builtInClient(id) : undefined),
    !personal?.shared?.worker,
  );
  const installed = (provider: string) => store.list().find((item) => item.provider === provider);
  const calendar = createCalendarSync({
    dir: dataDir,
    runner: calendarRunner,
    connected: (provider) => !!installed(provider),
    async acts() {
      const found = installed('google-calendar');
      const source = found && store.get(found.id);
      if (!source || source.kind !== 'mcp' || !asksItself(source)) return undefined;
      const token = await signIns.credential(source);
      return {
        start: (call) => googleActs.start(source, source.id, token, call),
        answer: (question, choice) => googleActs.answer(source, source.id, token, question, choice),
      };
    },
    async google(signal) {
      const found = installed('google-calendar');
      if (!found) return undefined;
      const source = store.get(found.id);
      if (source.kind !== 'mcp') return undefined;
      const token = await credentialOf(source);
      if (!token) throw new ApiError(400, 'Sign in to Google Calendar in Integrations again.');
      const client = await (createMcpClient ?? openMcpClient)(
        source,
        token,
        signal,
        mcpManifest(registry, source.provider),
      );
      return { source, client };
    },
  });
  // Replies still being written, under the id the app chose for each.
  const drafts = new Map<string, { text: string; thought: string }>();
  /** Answers with what was written so far when the reply is stopped under its draft id. */
  async function stoppable(
    res: ServerResponse,
    draft: unknown,
    work: (stop: AbortSignal, grown: { text: string; thought: string }) => Promise<unknown>,
  ): Promise<void> {
    const id = typeof draft === 'string' && draftId.test(draft) ? draft : '';
    const stop = new AbortController();
    const grown = { text: '', thought: '' };
    if (id) {
      drafts.set(id, grown);
      stops.set(id, stop);
    }
    try {
      send(res, 200, await work(stop.signal, grown));
    } catch (error) {
      if (!stop.signal.aborted) throw error;
      send(res, 200, { ...grown, steps: [], stopped: true });
    } finally {
      drafts.delete(id);
      stops.delete(id);
    }
  }
  const modelRequest = async (req: IncomingMessage) => {
    const body = asObject(await readBody(req, 196608));
    return files ? files.attach(body) : body;
  };
  const server = createServer(
    { maxHeaderSize: 8192, requestTimeout: 12000, headersTimeout: 8000 },
    async (req, res) => {
      const path = req.url ?? '';
      try {
        // Comes from the browser, so it has no local token. The one-time state stands in for it.
        if (path.startsWith('/oauth/callback?') && req.method === 'GET') {
          let text = 'You are signed in. You can close this page and go back to Maxelle.';
          try {
            const query = new URLSearchParams(path.slice(path.indexOf('?') + 1));
            if (!(await personal?.finish(query)) && !(await social.finish(query)))
              await shared?.changed((await signIns.finish(query)).id);
          } catch (error) {
            text = error instanceof ApiError ? error.message : 'Signing in did not work.';
          }
          return page(res, text);
        }
        const ingress = /^\/hooks\/([a-z0-9][a-z0-9_-]{0,62})$/.exec(path);
        if (ingress?.[1] && req.method === 'POST') {
          // An unknown address answers before the body is read.
          store.get(ingress[1]);
          const raw = await readBody(req, 1024 * 1024);
          const accepted = await deliver(ingress[1], req.headers, raw);
          return send(res, accepted ? 202 : 200, { accepted });
        }
        if (
          req.headers.origin ||
          !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(req.headers.host ?? '')
        )
          throw new ApiError(403, 'Control endpoints accept local native clients only.');
        if (!eq(req.headers.authorization ?? '', `Bearer ${store.controlToken}`))
          throw new ApiError(401, 'Local authorization required.');
        if (path === '/v1/integrations' && req.method === 'GET')
          return send(res, 200, {
            integrations: store.list().map(present),
            catalog: registry.catalog,
          });
        if (path === '/v1/inbox' && req.method === 'GET')
          return send(res, 200, { events: store.inbox() });
        if (path === '/v1/integrations' && req.method === 'POST') {
          const made = store.install(asObject(await readBody(req, 65536)));
          if (made.integration.kind !== 'mcp') await personal?.tendHooks();
          else await shared?.changed(made.integration.id);
          return send(res, 200, { ...made, integration: present(made.integration) });
        }
        const synced = /^\/v1\/calendar\/(read|write|google)$/.exec(path)?.[1];
        if (synced && req.method === 'POST') {
          const body = asObject(await readBody(req, 1024 * 1024));
          const step = synced === 'google' ? 'writeGoogle' : (synced as 'read' | 'write');
          return send(res, 200, await calendar[step](body));
        }
        if (path === '/v1/approvals' && req.method === 'GET' && approvals)
          return send(res, 200, { ...approvals.view(), watching: watch?.view() ?? null });
        const approving = /^\/v1\/approvals\/(add|remove|allow|marks|check|use|stop)$/.exec(
          path,
        )?.[1];
        if (approving && req.method === 'POST' && approvals) {
          const body = asObject(await readBody(req, 65536));
          if (approving === 'stop') {
            await watch?.stop();
            return send(res, 200, { ...approvals.view(), watching: null });
          }
          const step = approving as 'add' | 'remove' | 'allow' | 'marks' | 'check' | 'use';
          if (step === 'remove') visits?.forget(body.id);
          const answer = await approvals[step](body);
          if (step === 'remove' || step === 'allow' || step === 'marks') cloud?.phonesChanged?.();
          if (step === 'remove' || step === 'allow') await watch?.close();
          return send(res, 200, answer);
        }
        if (path === '/v1/visits' && req.method === 'GET' && visits)
          return send(res, 200, visits.view());
        const visiting = /^\/v1\/visits\/(look|stop|allow)$/.exec(path)?.[1];
        if (visiting && req.method === 'POST' && visits) {
          const { id } = asObject(await readBody(req, 4096));
          if (visiting === 'stop') return send(res, 200, await visits.stop(id));
          if (visiting === 'allow') return send(res, 200, await visits.allow(id));
          await visits.refresh(true);
          return send(res, 200, visits.view());
        }
        if (path === '/v1/social' && req.method === 'GET') return send(res, 200, social.view());
        const posting = /^\/v1\/social\/(post|auto-post|auto|cancel|look)$/.exec(path)?.[1];
        if (posting && req.method === 'POST') {
          const body = asObject(await readBody(req, 65536));
          if (posting === 'post') return send(res, 200, await social.publish(body));
          if (posting === 'auto-post') return send(res, 200, await social.autoPublish(body));
          if (posting === 'cancel') return send(res, 200, social.cancel(body));
          if (posting === 'look') return send(res, 200, await social.look(body));
          social.setAuto(body);
          return send(res, 200, social.view());
        }
        if (path === '/v1/models/reply' && req.method === 'POST') {
          if (typeof modelReply !== 'function')
            throw new ApiError(503, 'The model runtime is not available in this process.');
          const { draft, ...body } = await modelRequest(req);
          return await stoppable(res, draft, async (stop) => {
            const result = await modelResult(() => modelReply(body, stop));
            return { text: result.text };
          });
        }
        if (path === '/v1/assist' && req.method === 'POST') {
          if (typeof assist !== 'function')
            throw new ApiError(503, 'The model runtime is not available in this process.');
          const { draft, ...body } = await modelRequest(req);
          return await stoppable(res, draft, (stop, grown) =>
            modelResult(() =>
              assist(
                body,
                gateway,
                (text) => (grown.text = text),
                (thought) => (grown.thought = thought),
                stop,
              ),
            ),
          );
        }
        if (path === '/v1/providers' && providers) {
          if (req.method === 'GET') return send(res, 200, providers.list());
          if (req.method === 'POST')
            return send(res, 200, await providers.save(asObject(await readBody(req, 32768))));
        }
        const added = /^\/v1\/providers\/(own-[a-z0-9-]{1,40})$/.exec(path)?.[1];
        if (added && req.method === 'DELETE' && providers) {
          providers.remove(added);
          return send(res, 200, { ok: true });
        }
        if (path === '/v1/assistants' && req.method === 'GET' && assistants)
          return send(res, 200, { assistants: await assistants.list() });
        const other = /^\/v1\/assistants\/([a-z]+)(\/reply)?$/.exec(path);
        if (other?.[1] && assistants) {
          const [, id, replying] = other;
          if (req.method === 'DELETE' && !replying) {
            assistants.disconnect(id);
            return send(res, 200, { ok: true });
          }
          if (req.method !== 'POST') throw new ApiError(405, 'Unsupported method.');
          if (!replying) {
            await assistants.connect(id, asObject(await readBody(req, 8192)));
            return send(res, 200, { ok: true });
          }
          const { draft, ...body } = asObject(await readBody(req, 196608));
          if (typeof draft !== 'string' || !draftId.test(draft))
            throw new ApiError(400, 'Invalid request.');
          const stop = new AbortController();
          const grown = { text: '', thought: '' };
          drafts.set(draft, grown);
          stops.set(draft, stop);
          try {
            return send(
              res,
              200,
              await assistants.reply(id, body, stop.signal, (text) => (grown.text = text)),
            );
          } finally {
            drafts.delete(draft);
            stops.delete(draft);
          }
        }
        const halted = /^\/v1\/drafts\/([0-9a-f-]{36})\/stop$/.exec(path)?.[1];
        if (halted && req.method === 'POST') {
          stops.get(halted)?.abort();
          return send(res, 200, { ok: true });
        }
        const draft = /^\/v1\/drafts\/([0-9a-f-]{36})$/.exec(path)?.[1];
        if (draft && req.method === 'GET')
          return send(res, 200, drafts.get(draft) ?? { text: '', thought: '' });
        if (path === '/v1/control' && req.method === 'POST' && control)
          return send(res, 200, await control.start(await modelRequest(req)));
        const task = /^\/v1\/control\/([0-9a-f-]{36})(?:\/(answer|stop))?$/.exec(path);
        if (task?.[1] && control) {
          const [, id, operation] = task;
          if (req.method === 'GET' && !operation) return send(res, 200, control.status(id));
          if (req.method !== 'POST' || !operation) throw new ApiError(405, 'Unsupported method.');
          const body = asObject(await readBody(req, 4096));
          if (operation === 'stop') control.stop(id);
          else control.answer(id, String(body.ask), body.allowed === true);
          return send(res, 200, control.status(id));
        }
        const step = /^\/v1\/project\/([a-z]+)$/.exec(path)?.[1];
        if (step && req.method === 'POST' && folders)
          return send(res, 200, await folders.act(step, asObject(await readBody(req, 196608))));
        const coded = /^\/v1\/code\/([a-z-]+)$/.exec(path)?.[1];
        if (coded && req.method === 'POST' && code)
          return send(res, 200, await code.act(coded, asObject(await readBody(req, 196608))));
        const remote = /^\/v1\/cloud\/([a-z]+)$/.exec(path)?.[1];
        if (remote && req.method === 'POST' && cloud)
          return send(res, 200, await cloud.act(remote, asObject(await readBody(req, 65536))));
        if (path === '/v1/files' && req.method === 'POST' && files)
          return send(res, 200, await files.save(asObject(await readBody(req, maxWorkspace))));
        const stored = /^\/v1\/files\/([0-9a-f-]{36})(?:\/(look|open|reveal))?$/.exec(path);
        if (stored?.[1] && files) {
          const [, id, operation] = stored;
          if (req.method === 'GET' && operation === 'look')
            return send(res, 200, await files.look(id));
          if (req.method === 'GET' && !operation) return send(res, 200, await files.read(id));
          if (req.method === 'DELETE' && !operation) await files.remove(id);
          else if (req.method === 'POST' && (operation === 'open' || operation === 'reveal'))
            await files.show(id, operation);
          else throw new ApiError(405, 'Unsupported method.');
          return send(res, 200, { ok: true });
        }
        if (path === '/v1/voice/live' && req.method === 'POST' && voice?.live)
          return send(res, 200, await voice.live(asObject(await readBody(req, 262_144))));
        const speech = /^\/v1\/voice\/(wake|hear|say)$/.exec(path)?.[1];
        if (speech && req.method === 'POST' && voice) {
          const body = asObject(await readBody(req, speech === 'hear' ? maxWorkspace : 8192));
          const work = speech === 'hear' ? voice.hear : speech === 'say' ? voice.say : voice.wake;
          return send(res, 200, await work(body));
        }
        if (path === '/v1/models/list' && req.method === 'POST' && listModels)
          return send(res, 200, await listModels(asObject(await readBody(req, 4096))));
        if (path === '/v1/accounts' && req.method === 'GET' && accounts)
          return send(res, 200, await accounts.statuses());
        if (path === '/v1/accounts/limits' && req.method === 'GET' && accounts)
          return send(res, 200, { limits: (await accounts.limits().catch(() => null)) ?? null });
        const account = /^\/v1\/accounts\/(codex-sdk|claude-sdk)\/(login|cancel|logout|use)$/.exec(
          path,
        );
        if (account && req.method === 'POST' && accounts) {
          const provider = account[1] === 'codex-sdk' ? 'codex-sdk' : 'claude-sdk';
          const operation = account[2] as 'login' | 'cancel' | 'logout' | 'use';
          try {
            await accounts[operation]?.(provider);
          } catch {
            throw new ApiError(
              503,
              operation === 'login'
                ? 'Could not start signing in. Try again.'
                : operation === 'use'
                  ? 'Could not use it. Sign in to that program first.'
                  : 'Could not sign out. Try again.',
            );
          }
          return send(res, 200, { ok: true });
        }
        if (path === '/v1/account' && req.method === 'GET' && personal)
          return send(res, 200, personal.status());
        const accountStep = /^\/v1\/account\/([a-z-]+)$/.exec(path)?.[1];
        if (accountStep && req.method === 'POST' && personal) {
          // Both carry what the app holds, which can be long.
          const large = accountStep === 'sync' || accountStep === 'documents';
          const body = asObject(await readBody(req, large ? maxWorkspace : 4096));
          if (goes.includes(accountStep)) await shared?.takeBack();
          const done = await personal.act(accountStep, body);
          if (accountStep === 'keep') await shared?.tend().catch(() => {});
          if (accountStep === 'sync') void visits?.refresh();
          return send(res, 200, done);
        }
        if (path === '/v1/integrations/find' && req.method === 'POST') {
          const { query } = asObject(await readBody(req, 4096));
          const found = await directory(String(query ?? ''));
          return send(res, 200, { servers: found.servers, programs: found.programs.map(offered) });
        }
        if (path === '/v1/integrations/program' && req.method === 'POST') {
          const { offer, settings } = asObject(await readBody(req, 65536));
          const found = typeof offer === 'string' ? offers.get(offer) : undefined;
          if (!found) throw new ApiError(410, 'This offer is no longer current. Ask again.');
          const { program, name } = found;
          const entered = enteredSettings(program, settings);
          if (!programs.runner(program.registry)) {
            const { runner, url } = installPages[program.registry];
            throw new ApiError(
              424,
              `${runner} was not found on this computer. Install it from ${url}`,
            );
          }
          return send(res, 200, store.installProgram(program, name, entered));
        }
        if (path === '/v1/integrations/access' && req.method === 'POST') {
          const { url } = asObject(await readBody(req, 4096));
          return send(res, 200, { access: await accessOf(String(url ?? '')) });
        }
        // Sealed like the other secrets, and never part of the workspace.
        const hidden = /^\/v1\/hidden\/([a-z0-9][a-z0-9_-]{0,62})$/.exec(path)?.[1];
        if (hidden) {
          const key = `hidden:${hidden}`;
          if (req.method === 'GET') {
            const saved = store.vault.get(key, 'maxelle:hidden');
            return send(res, 200, {
              table: saved ? (JSON.parse(saved) as unknown) : null,
              durable: vaultKey?.length === 32,
            });
          }
          if (req.method === 'DELETE') store.vault.delete(key);
          else if (req.method === 'POST') {
            const { table } = asObject(await readBody(req, 524288));
            store.vault.set(key, 'maxelle:hidden', hiddenTable(table));
          } else throw new ApiError(405, 'Unsupported method.');
          return send(res, 200, { ok: true, durable: vaultKey?.length === 32 });
        }
        const route =
          /^\/v1\/integrations\/([a-z0-9][a-z0-9_-]{0,62})(?:\/(test|tools|call|act|sign-in|cloud))?$/.exec(
            path,
          );
        if (!route?.[1]) throw new ApiError(404, 'Unknown local endpoint.');
        const [, id, operation] = route;
        if (req.method === 'DELETE' && !operation) {
          const found = store.get(id);
          const { kind } = found;
          if (builtIn(found.provider)) await social.forget(found);
          void shared?.forget(id);
          store.remove(id);
          await programs.remove(id);
          if (kind !== 'mcp') void personal?.tendHooks();
          return send(res, 200, { removed: true });
        }
        if (
          req.method !== 'POST' ||
          (operation !== 'test' &&
            operation !== 'tools' &&
            operation !== 'call' &&
            operation !== 'act' &&
            operation !== 'sign-in' &&
            operation !== 'cloud')
        )
          throw new ApiError(405, 'Unsupported method.');
        const source = store.get(id);
        const body = asObject(await readBody(req, 65536));
        if (source.kind !== 'mcp') {
          if (operation !== 'test')
            throw new ApiError(400, 'Webhook integrations receive events only.');
          const last = store.inbox().find((event) => event.sourceId === id);
          return send(res, 200, {
            ok: !!last,
            detail: last
              ? `Signed delivery received at ${last.receivedAt}.`
              : 'Waiting for a signed delivery. Add the address at the sender and send a test event.',
          });
        }
        if (operation === 'cloud') {
          if (!shared) throw new ApiError(404, 'Unknown local endpoint.');
          if (typeof body.on !== 'boolean') throw new ApiError(400, 'This request is not valid.');
          await shared.set(source, body.on);
          return send(res, 200, { cloud: shared.view(source) ?? 'closed' });
        }
        const manifest = mcpManifest(registry, source.provider);
        const program = source.provider === 'local';
        const own = builtIn(source.provider);
        const client = program ? programClient(id) : own ? builtInClient(id) : createMcpClient;
        const credential = async () => (program ? undefined : credentialOf(source));
        if (program && operation === 'sign-in')
          throw new ApiError(400, 'A program on this computer has no sign-in.');
        if (
          program &&
          operation === 'test' &&
          !(await programs.wait(id, store.program(id), startingWait))
        )
          return send(res, 200, { ok: false, starting: true, detail: starting });
        if (own && operation === 'test') return send(res, 200, await social.test(source));
        if (own && operation === 'sign-in') {
          if (source.provider !== 'x') throw new ApiError(400, 'This service takes a token.');
          social.signIn(source, body.clientId);
          return send(res, 200, { started: true });
        }
        if (operation === 'sign-in') {
          const { clientId, clientSecret } = body;
          const own =
            typeof clientId === 'string' && typeof clientSecret === 'string' && clientId
              ? { clientId: clientId.slice(0, 500), clientSecret: clientSecret.slice(0, 500) }
              : new URL(source.url).hostname.endsWith('.googleapis.com') && hasGoogleApp()
                ? googleApp
                : undefined;
          await signIns.start(source, own, manifest?.scope);
          return send(res, 200, { started: true });
        }
        if (operation === 'act' && asksItself(source)) {
          const { question, choice } = body;
          const answering = typeof question === 'string' && typeof choice === 'string';
          const call = answering ? undefined : actCall(manifest?.acts, body);
          const token = await signIns.credential(source);
          const outcome = call
            ? await googleActs.start(source, id, token, call)
            : await googleActs.answer(source, id, token, String(question), String(choice));
          if ('question' in outcome || 'declined' in outcome)
            return send(res, 200, { done: false, ...outcome });
          return send(res, 200, { done: true, url: pageOf(outcome.result) });
        }
        if (operation === 'act') {
          const change = body.kind === 'change';
          const done = await mcpOperation(
            source,
            await credential(),
            change ? 'change' : 'act',
            { ...(change ? changeCall(body) : actCall(manifest?.acts, body)) },
            client,
            manifest,
          );
          const url =
            'result' in done ? pageOf(done.result, change ? ownSite(source.url) : undefined) : '';
          return send(res, 200, { done: true, url });
        }
        return send(
          res,
          200,
          await mcpOperation(
            source,
            program ? undefined : ((own ? undefined : body.token) ?? (await credentialOf(source))),
            operation,
            body,
            client,
            manifest,
          ),
        );
      } catch (error) {
        send(res, error instanceof ApiError ? error.status : 500, {
          error: error instanceof ApiError ? error.message : 'Local runtime error.',
        });
      }
    },
  );
  server.keepAliveTimeout = 4000;
  server.maxRequestsPerSocket = 50;
  server.maxConnections = 64;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    await social.close();
    store.close();
    throw error;
  }
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    store.close();
    throw new Error('Expected a local TCP address.');
  }
  // Only the process that got the port may touch posts that are waiting.
  social.start();
  void visits?.refresh();
  return {
    server,
    address,
    close: async () => {
      assistants?.close?.();
      const stopped = programs.close();
      for (const stop of stops.values()) stop.abort();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
      await stopped;
      await code?.close();
      await social.close();
      store.close();
    },
  };
}
