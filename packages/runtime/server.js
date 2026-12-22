import {startServer,ApiError} from '../integrations/server.js';
import {createRegistry} from '../providers/registry.js';
import {openaiAdapter,ollamaAdapter} from '../providers/api.js';
import {claudeAdapter,codexAdapter} from '../providers/agents.js';

const registry = createRegistry([openaiAdapter(), ollamaAdapter(), claudeAdapter(), codexAdapter()]);
const shutdown = new AbortController();
const server = await startServer({
  modelReply: async input => {
    try { return await registry.reply(input, {apiKey:input.apiKey,signal:AbortSignal.any([shutdown.signal,AbortSignal.timeout(90000)])}); }
    catch (error) {
      // Upstream errors can echo prompts, authorization headers or SDK diagnostics.
      const fixed = ['Add an OpenAI API key in Settings.', 'Choose a model downloaded to this computer.',
        'The local server did not confirm local model weights.',
        'Set ANTHROPIC_API_KEY for the Jinx process to use Claude Agent SDK.',
        'Add an OpenAI API key or set CODEX_API_KEY for Jinx.', 'Conversation exceeds the context limit.',
        'Provider returned no usable text.', 'Unknown provider.', 'Invalid provider or model.'];
      if (fixed.includes(error.message)) throw new ApiError(400,error.message);
      if (error.name === 'AbortError' || error.name === 'TimeoutError') throw new ApiError(504,'The provider timed out.');
      if (error.status === 401 || error.status === 403) throw new ApiError(403,'The provider rejected the credentials or model.');
      if (error.status === 429) throw new ApiError(429,'The provider rate limit or billing limit was reached.');
      throw new ApiError(503,'Could not get a reply. Check the provider, model, credentials and connection.');
    }
  }
});
process.stdout.write('JINX_RUNTIME_READY\n');
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  shutdown.abort();
  await server.close();
  process.exitCode = 0;
}
for (const name of ['SIGTERM','SIGINT']) process.once(name, stop);
if (process.env.JINX_NATIVE_CHILD === '1') {
  process.stdin.resume();
  process.stdin.on('end', stop);
}
