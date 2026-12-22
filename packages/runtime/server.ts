import { startServer, ApiError } from '../integrations/server.js';
import { createRegistry, type ModelReply } from '../providers/registry.js';
import { openaiAdapter, ollamaAdapter } from '../providers/api.js';
import { claudeAdapter, codexAdapter } from '../providers/agents.js';
import { createAssist } from './assist.js';

const registry = createRegistry([
  openaiAdapter(),
  ollamaAdapter(),
  claudeAdapter(),
  codexAdapter(),
]);
const shutdown = new AbortController();

// Only errors composed locally may cross the HTTP boundary. SDK errors can
// contain request headers, prompt fragments or provider-specific diagnostics.
const publicErrors = new Set([
  'Add an OpenAI API key in Settings.',
  'Choose a model downloaded to this computer.',
  'The local server did not confirm local model weights.',
  'Set ANTHROPIC_API_KEY for the Maxelle process to use Claude Agent SDK.',
  'Add an OpenAI API key or set CODEX_API_KEY for Maxelle.',
  'Conversation exceeds the context limit.',
  'Send between 1 and 96 messages.',
  'Invalid message in conversation.',
  'Provider returned no usable text.',
  'Unknown provider.',
  'Invalid provider or model.',
]);

async function modelReply(input: unknown): Promise<ModelReply> {
  const validKey =
    typeof input === 'object' &&
    input !== null &&
    'apiKey' in input &&
    typeof input.apiKey === 'string'
      ? input.apiKey
      : undefined;
  try {
    return await registry.reply(input, {
      ...(validKey === undefined ? {} : { apiKey: validKey }),
      signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(90_000)]),
    });
  } catch (error) {
    if (error instanceof Error && publicErrors.has(error.message))
      throw new ApiError(400, error.message);
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      throw new ApiError(504, 'The provider timed out.');
    }
    const status =
      typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined;
    if (status === 401 || status === 403)
      throw new ApiError(403, 'The provider rejected the credentials or model.');
    if (status === 429)
      throw new ApiError(429, 'The provider rate limit or billing limit was reached.');
    throw new ApiError(
      503,
      'Could not get a reply. Check the provider, model, credentials and connection.',
    );
  }
}

const server = await startServer({ modelReply, assist: createAssist(modelReply) });
process.stdout.write('MAXELLE_RUNTIME_READY\n');
let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  shutdown.abort();
  await server.close();
  process.exitCode = 0;
}
for (const name of ['SIGTERM', 'SIGINT'] as const) process.once(name, stop);
if (process.env.MAXELLE_NATIVE_CHILD === '1') {
  process.stdin.resume();
  process.stdin.on('end', stop);
}
