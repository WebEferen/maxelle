import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { startServer, ApiError } from '../integrations/server.js';
import {
  cannotSee,
  createRegistry,
  type ModelReply,
  type ToolAccess,
} from '../providers/registry.js';
import { geminiAdapter, openaiAdapter, ollamaAdapter } from '../providers/api.js';
import { claudeAdapter, codexAdapter } from '../providers/agents.js';
import { codexTooOld } from '../providers/local-codex.js';
import {
  claudeModels,
  decodeCodexModels,
  geminiBadKey,
  geminiDeclined,
  geminiModels,
  geminiUnfinished,
  ollamaModels,
  openaiModels,
  type ModelOption,
} from '../providers/models.js';
import type { JsonObject } from '../integrations/contracts.js';
import {
  accountEnvironment,
  accountHost,
  codexStore,
  createAccounts,
  programSignedOut,
} from './accounts.js';
import { createAccount } from './account.js';
import { createPrograms } from './programs.js';
import { createApprovals } from './approvals.js';
import { createVisits } from './visits.js';
import { yielding } from '../control/cloud.js';
import { browserHands, createTurns, screenHands } from '../control/hands.js';
import { createWatch } from './watch.js';
import { createAssist, longestReply } from './assist.js';
import { quietLimit } from './quiet-limit.js';
import { createAssistants } from './assistants.js';
import { createCloudComputer } from './computer.js';
import { maxelleAdapter } from './maxelle-models.js';
import { maxelleModels, maxelleSays } from '../sync/models.js';
import { createFiles } from './files.js';
import { createLocalModels } from './local-models.js';
import { createOwnProviders, notAgreed, type OwnProviders } from './own-providers.js';
import { isOwnProvider } from '../core/provider-offer.js';
import { createLocalOllama } from './local-ollama.js';
import { createLiveCalls } from './calls.js';
import { serveLocal } from './local-routes.js';
import { createPrivacy } from './privacy.js';
import { createVoice } from './voice.js';
import { Browser } from '../control/browser.js';
import { Chromium } from '../control/chromium.js';
import { hostChannel, WebView } from '../control/web-view.js';
import { createControl } from '../control/runs.js';
import { controlSurfaces } from '../control/surfaces.js';
import { Computer } from '../control/computer.js';
import { createFolders } from '../code/folders.js';
import { createProjects } from '../code/projects.js';

const dataDir = process.env.MAXELLE_INTEGRATIONS_DIR || join(homedir(), '.maxelle', 'integrations');
const programs = createPrograms();
const accountsFolder = join(dataDir, 'accounts');
const accounts = createAccounts(accountsFolder, { ...accountHost(accountsFolder), programs });
const profiles = {
  profile: accounts.profile,
  program: accounts.program,
  withCodex: accounts.withCodex,
  environment: accountEnvironment,
  codexStore,
};
let own: OwnProviders | undefined;
const registry = createRegistry(
  [
    openaiAdapter(),
    geminiAdapter(),
    ollamaAdapter(),
    claudeAdapter(undefined, profiles),
    codexAdapter(undefined, profiles),
    maxelleAdapter({
      models: (body, signal) => {
        if (!personal) throw new Error(maxelleSays.signIn);
        return personal.models(body, signal).catch((error: unknown) => {
          if (error instanceof ApiError && error.status === 401)
            throw new Error(maxelleSays.signIn);
          throw error;
        });
      },
    }),
  ],
  (id) => (isOwnProvider(id) ? own?.adapter(id) : undefined),
);
const shutdown = new AbortController();

// Only errors composed locally may cross the HTTP boundary. SDK errors can
// contain request headers, prompt fragments or provider-specific diagnostics.
const overloaded = 'The provider is overloaded right now.';
const limitReached = 'The provider rate limit or billing limit was reached.';
const publicErrors = new Set([
  'Add an OpenAI API key in Settings.',
  'Add a Gemini API key in Settings.',
  geminiBadKey,
  geminiDeclined,
  geminiUnfinished,
  'Choose a model downloaded to this computer.',
  'The local server did not confirm local model weights.',
  'Sign in to Claude in Settings.',
  'Sign in with ChatGPT or add an OpenAI API key in Settings.',
  ...Object.values(programSignedOut),
  codexTooOld,
  'Conversation exceeds the context limit.',
  'Send between 1 and 96 messages.',
  'Invalid message in conversation.',
  'Provider returned no usable text.',
  'Unknown provider.',
  notAgreed,
  'The task took too many steps.',
  'Invalid provider or model.',
  cannotSee,
  ...Object.values(maxelleSays),
]);

async function modelReply(
  input: unknown,
  task?: { tools: ToolAccess; signal: AbortSignal },
  onText?: (text: string) => void,
  onSearch?: (query: string) => void,
  onThought?: (text: string) => void,
  stop?: AbortSignal,
  onUsage?: (tokens: number) => void,
): Promise<ModelReply> {
  const validKey =
    typeof input === 'object' &&
    input !== null &&
    'apiKey' in input &&
    typeof input.apiKey === 'string'
      ? input.apiKey
      : undefined;
  const quiet = quietLimit(onSearch ? 170_000 : 90_000);
  const heard =
    <T>(tell: (value: T) => void) =>
    (value: T) => {
      quiet.heard();
      tell(value);
    };
  try {
    return await registry.reply(input, {
      ...(validKey === undefined ? {} : { apiKey: validKey }),
      ...(task ? { tools: task.tools } : {}),
      ...(onText ? { onText: heard(onText) } : {}),
      ...(onSearch ? { onSearch: heard(onSearch) } : {}),
      ...(onThought ? { onThought: heard(onThought) } : {}),
      ...(onUsage ? { onUsage } : {}),
      signal: AbortSignal.any([
        shutdown.signal,
        ...(task ? [task.signal] : [quiet.signal, AbortSignal.timeout(longestReply)]),
        ...(stop ? [stop] : []),
      ]),
    });
  } catch (error) {
    const status =
      typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined;
    // With a status there is more to say than that Google did not finish.
    if (
      error instanceof Error &&
      publicErrors.has(error.message) &&
      !(status && error.message === geminiUnfinished)
    )
      throw new ApiError(400, error.message);
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      throw new ApiError(504, 'The provider timed out.');
    }
    if (status === 401 || status === 403)
      throw new ApiError(403, 'The provider rejected the credentials or model.');
    if (status === 429)
      throw new ApiError(
        429,
        error instanceof Error && error.message.startsWith(limitReached)
          ? error.message
          : limitReached,
      );
    if (status === 503 || status === 529) throw new ApiError(503, overloaded);
    throw new ApiError(
      503,
      'Could not get a reply. Check the provider, model, credentials and connection.',
    );
  } finally {
    quiet.end();
  }
}

async function listModels(input: JsonObject): Promise<{ models: ModelOption[] }> {
  const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(20_000)]);
  const context = {
    signal,
    ...(typeof input.apiKey === 'string' ? { apiKey: input.apiKey } : {}),
  };
  const provider = String(input.provider);
  const added = own;
  const list =
    isOwnProvider(provider) && added
      ? () => added.models(provider, signal)
      : {
          openai: () => openaiModels(context),
          gemini: () => geminiModels(context),
          ollama: () => ollamaModels(context),
          maxelle: async () =>
            maxelleModels.map((model) => ({ ...model, efforts: [...model.efforts] })),
          'claude-sdk': () => claudeModels(context),
          'codex-sdk': async () =>
            decodeCodexModels(await accounts.codexRequest('model/list', { limit: 100 })),
        }[provider];
  if (!list) throw new ApiError(400, 'Unknown provider.');
  try {
    return { models: await list() };
  } catch (error) {
    if (error instanceof Error && publicErrors.has(error.message))
      throw new ApiError(400, error.message);
    throw new ApiError(
      503,
      provider === 'ollama'
        ? 'Ollama is not running on this computer.'
        : 'Could not load the model list.',
    );
  }
}

// On Linux the app cannot draw web pages next to its own, so a separate browser does it.
const ownView = process.env.MAXELLE_WEB_VIEW === '1';
const pages = ownView
  ? new WebView(hostChannel(process.stdin, process.stdout))
  : new Chromium({
      profile: join(dataDir, 'browser'),
      headless: process.env.MAXELLE_BROWSER_HEADLESS === '1',
    });
const browser = new Browser(pages);
let personal: ReturnType<typeof createAccount> | undefined;
const cloud = createCloudComputer({
  service: (body, ms) => {
    if (!personal) throw new ApiError(401, 'Sign in to your Maxelle account first.');
    return personal.computer(body, ms);
  },
});
const turns = createTurns();
const seenComputer = new Computer(process.env.MAXELLE_CONTROL_BIN, () => {});
const watch = createWatch({
  device: () => personal?.here(),
  send: (parcel) => personal?.live(parcel),
  shots: {
    window: (width) => browser.screenshot(width),
    screen: (width) => seenComputer.film(width),
  },
  video: (width, frame, ended) => seenComputer.video(width, frame, ended),
  hands: { window: browserHands(browser), screen: screenHands(seenComputer) },
  hold: turns.hold,
});
const control = createControl(
  (input, tools, signal, onThought) =>
    modelReply(input, { tools, signal }, undefined, undefined, onThought),
  controlSurfaces(
    new Browser(yielding(pages, turns)),
    process.env.MAXELLE_CONTROL_BIN,
    cloud,
    turns,
  ),
  { held: turns.held },
);
const files = createFiles(join(dataDir, 'files'));
const folders = createFolders({
  dir: join(dataDir, 'folders'),
  appData: dirname(dataDir),
  reply: (input, tools, signal, onText, onThought, onUsage) =>
    modelReply(
      input,
      tools && { tools, signal },
      onText,
      undefined,
      onThought,
      tools ? undefined : signal,
      onUsage,
    ),
  attach: (input) => files.attach(input),
});
/** The host writes the vault key as the first line, before anything else can reach this process. */
async function readVaultKey(): Promise<Buffer | undefined> {
  if (process.env.MAXELLE_NATIVE_CHILD !== '1') return undefined;
  const line = await new Promise<string>((resolve) => {
    let text = '';
    const read = (chunk: Buffer) => {
      text += chunk.toString('latin1');
      if (!text.includes('\n') && text.length < 200) return;
      process.stdin.off('data', read);
      process.stdin.pause();
      resolve(text.split('\n')[0].trim());
    };
    process.stdin.on('data', read);
    process.stdin.once('end', () => resolve(''));
  });
  return /^[0-9a-f]{64}$/.test(line) ? Buffer.from(line, 'hex') : undefined;
}
const vaultKey = await readVaultKey();
const voice = createVoice();
const liveCalls = createLiveCalls({
  service: async (body) => {
    if (!personal) throw new ApiError(401, maxelleSays.signIn);
    return personal.voice(body);
  },
});
const server = await startServer({
  modelReply: (input, stop) => modelReply(input, undefined, undefined, undefined, undefined, stop),
  assist: createAssist((input, onText, onSearch, onThought, stop) =>
    modelReply(input, undefined, onText, onSearch, onThought, stop),
  ),
  control,
  folders,
  code: ({ vault }) => createProjects({ dir: join(dataDir, 'code'), folders, vault }),
  dataDir,
  listModels,
  accounts,
  account: (parts) => {
    const account = (personal = createAccount({
      ...parts,
      worker: process.env.MAXELLE_CLOUD_WORKER === '1',
      live: watch.hear,
    }));
    return {
      ...account,
      async act(step, body) {
        // Signing out leaves nothing running that this account pays hours for.
        if (step === 'leave' || step === 'erase') {
          await watch.close();
          await cloud.close();
          await liveCalls.close();
        }
        return account.act(step, body);
      },
    };
  },
  cloud,
  assistants: (parts) => createAssistants(parts, { programs }),
  providers: ({ vault, dataDir }) =>
    (own = createOwnProviders({ vault, path: join(dirname(dataDir), 'providers.json') })),
  approvals: createApprovals,
  visits: createVisits,
  watch,
  files,
  voice: { ...voice, live: liveCalls.act },
  ...(vaultKey ? { vaultKey } : {}),
}).catch((error: unknown) => {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'EADDRINUSE')
    process.stderr.write('MAXELLE_RUNTIME_PORT_IN_USE\n');
  throw error;
});
const models = createLocalModels(join(dirname(dataDir), 'models'));
const privacy = createPrivacy(models);
const ollama = createLocalOllama();
serveLocal(server.server, (await readFile(join(dataDir, 'control-token'), 'utf8')).trim(), {
  models,
  ollama,
  privacy,
});
process.stdout.write('MAXELLE_RUNTIME_READY\n');
let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  shutdown.abort();
  await watch.close();
  seenComputer.close();
  accounts.close();
  personal?.close();
  voice.close();
  await liveCalls.close();
  privacy.close();
  ollama.stop();
  // The host waits a moment only, so nothing here waits for another.
  await Promise.allSettled([
    control.close(),
    folders.close(),
    browser.close(),
    cloud.close(),
    server.close(),
    models.close(),
  ]);
  process.exitCode = 0;
}
for (const name of ['SIGTERM', 'SIGINT'] as const) process.once(name, stop);
if (process.env.MAXELLE_NATIVE_CHILD === '1') {
  process.stdin.resume();
  process.stdin.on('end', stop);
}
