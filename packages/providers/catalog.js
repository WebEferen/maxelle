export const providerDescriptors = Object.freeze([
  { id: 'ollama', label: 'Ollama', defaultModel: 'llama3.2', kind: 'local', auth: 'none' },
  { id: 'openai', label: 'OpenAI API', defaultModel: 'gpt-4o-mini', kind: 'api', auth: 'keyring' },
  { id: 'claude-sdk', label: 'Claude Agent SDK', defaultModel: 'sonnet', kind: 'sdk', auth: 'ANTHROPIC_API_KEY' },
  { id: 'codex-sdk', label: 'Codex SDK', defaultModel: 'gpt-5.2-codex', kind: 'sdk', auth: 'keyring or CODEX_API_KEY' }
].map(Object.freeze));
