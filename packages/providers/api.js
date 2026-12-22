const safeFetch = (url, init) => fetch(url, { ...init, redirect: 'error' });
export function openaiAdapter(load = () => import('openai')) {
  return { id: 'openai', async generate({ model, messages }, { apiKey, signal }) {
    const key = apiKey ?? process.env.OPENAI_API_KEY;
    if (!key) throw new Error('Add an OpenAI API key in Settings.');
    const { default: OpenAI } = await load();
    const client = new OpenAI({ apiKey: key, baseURL: 'https://api.openai.com/v1', fetch: safeFetch, maxRetries: 0 });
    const output = await client.chat.completions.create({ model, messages, store: false, max_completion_tokens: 2048 }, { signal });
    const message = output.choices?.[0]?.message;
    return message?.content || message?.refusal;
  }};
}

export function ollamaAdapter(load = () => import('ollama')) {
  return { id: 'ollama', async generate({ model, messages }, { signal }) {
    if (/[-:]cloud(?:$|:)/i.test(model)) throw new Error('Choose a model downloaded to this computer.');
    const { Ollama } = await load();
    const localFetch = (url, init) => safeFetch(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal,signal]) : signal });
    const local = new Ollama({ host: 'http://127.0.0.1:11434', fetch: localFetch });
    const metadata = await local.show({ model });
    if (metadata.remote_model || metadata.remote_host || !Object.keys(metadata.model_info ?? {}).length)
      throw new Error('The local server did not confirm local model weights.');
    const result = await local.chat({ model, messages, stream: false, options: { num_predict: 2048 } });
    return result.message?.content;
  }};
}
