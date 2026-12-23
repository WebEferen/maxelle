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
    id: 'gemini',
    label: 'Gemini API',
    defaultModel: 'gemini-3.8-flash',
    kind: 'api',
    auth: 'keyring',
    webSearch: false,
  },
  {
    id: 'maxelle',
    label: 'Maxelle models',
    defaultModel: 'gemini-3.8-flash',
    kind: 'api',
    auth: 'account',
    webSearch: false,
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

/** Assistants of other makers that the person runs on this computer. */
export const otherAssistants = [
  {
    id: 'hermes',
    name: 'Hermes Agent',
    agent: 'Hermes',
    model: 'hermes-agent',
    address: 'http://127.0.0.1:8642',
    secret: 'API server key',
    steps: [
      {
        text: 'Add these lines to ~/.hermes/.env, with a long secret of your choice after the second.',
        lines: ['API_SERVER_ENABLED=true', 'API_SERVER_KEY='],
      },
      { text: 'Start the gateway.', lines: ['hermes gateway'] },
    ],
  },
  {
    id: 'openclaw',
    name: 'OpenClaw',
    agent: 'OpenClaw',
    model: 'openclaw/default',
    address: 'http://127.0.0.1:18789',
    secret: 'Gateway token or password',
    steps: [
      {
        text: 'Set this to true in the Gateway configuration.',
        lines: ['gateway.http.endpoints.chatCompletions.enabled'],
      },
      { text: 'Restart the Gateway.', lines: [] },
    ],
  },
] as const;
export type OtherAssistant = (typeof otherAssistants)[number];
export const otherAssistant = (provider: string): OtherAssistant | undefined =>
  otherAssistants.find(({ id }) => id === provider);
