export interface ProviderDescriptor {
  readonly id: string;
  readonly label: string;
  readonly defaultModel: string;
  readonly kind: 'local' | 'api' | 'sdk';
  readonly auth: string;
  /** The provider can search the web by itself while it writes a reply. */
  readonly webSearch: boolean;
}

const descriptors = [
  {
    id: 'ollama',
    label: 'Ollama',
    defaultModel: 'llama3.2',
    kind: 'local',
    auth: 'none',
    webSearch: false,
  },
  {
    id: 'openai',
    label: 'OpenAI API',
    defaultModel: 'gpt-4o-mini',
    kind: 'api',
    auth: 'keyring',
    webSearch: true,
  },
  {
    id: 'claude-sdk',
    label: 'Claude Agent SDK',
    defaultModel: 'sonnet',
    kind: 'sdk',
    auth: 'ANTHROPIC_API_KEY',
    webSearch: true,
  },
  {
    id: 'codex-sdk',
    label: 'Codex SDK',
    defaultModel: 'gpt-5.2-codex',
    kind: 'sdk',
    auth: 'keyring or CODEX_API_KEY',
    webSearch: true,
  },
] as const satisfies readonly ProviderDescriptor[];

export const searchesWeb = (provider: string): boolean =>
  descriptors.some(({ id, webSearch }) => id === provider && webSearch);

export const providerDescriptors = Object.freeze(
  descriptors.map((provider) => Object.freeze(provider)),
);
