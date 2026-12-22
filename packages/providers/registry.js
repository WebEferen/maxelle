const idPattern = /^[a-z][a-z0-9-]{0,48}$/;
const acceptedRoles = new Set(['system','user','assistant']);
export function validateTurn(request) {
  if (!request || !idPattern.test(request.provider ?? '') || typeof request.model !== 'string' ||
      !/^[a-zA-Z0-9_.:/-]{1,160}$/.test(request.model)) throw new Error('Invalid provider or model.');
  const messages = request.messages;
  if (!Array.isArray(messages) || !messages.length || messages.length > 96) throw new Error('Send between 1 and 96 messages.');
  let bytes = 0;
  for (const message of messages) {
    if (!message || !acceptedRoles.has(message.role) || typeof message.content !== 'string' || !message.content.trim())
      throw new Error('Invalid message in conversation.');
    bytes += Buffer.byteLength(message.content);
  }
  if (bytes > 160000) throw new Error('Conversation exceeds the context limit.');
  return { provider: request.provider, model: request.model, messages: messages.map(({role,content}) => ({role,content})) };
}

// The credential is host context: never part of a stored ModelTurn or a reply.
export function createRegistry(adapters) {
  const available = new Map();
  for (const adapter of adapters) {
    if (!idPattern.test(adapter.id) || typeof adapter.generate !== 'function' || available.has(adapter.id))
      throw new Error('Invalid or duplicate model adapter.');
    available.set(adapter.id, adapter);
  }
  return {
    ids: () => [...available.keys()],
    async reply(request, { apiKey, signal } = {}) {
      const turn = validateTurn(request);
      const adapter = available.get(turn.provider);
      if (!adapter) throw new Error('Unknown provider.');
      const text = await adapter.generate(turn, { apiKey, signal: signal ?? AbortSignal.timeout(90000) });
      if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 512000) throw new Error('Provider returned no usable text.');
      return {text};
    }
  };
}
