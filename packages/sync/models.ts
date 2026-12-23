/** Models on our own account, for Ultimate. The service and the apps both read them here. */
export const maxelleModels = [
  {
    id: 'gemini-3.8-flash',
    name: 'Gemini 3.8 Flash',
    description: '',
    isDefault: true,
    efforts: ['low', 'medium', 'high'],
  },
  {
    id: 'gemini-3.5-flash-lite',
    name: 'Gemini 3.5 Flash-Lite',
    description: 'uses fewer credits',
    isDefault: false,
    efforts: ['minimal', 'low', 'medium', 'high'],
  },
] as const;

/** Everything the service says about these models. Only these texts reach the person. */
export const maxelleSays = {
  unavailable: 'Maxelle models are not available right now.',
  plan: 'Maxelle models are part of Ultimate.',
  signIn: 'Sign in to your Maxelle account to use Maxelle models.',
  credits:
    'You do not have enough model credits for this. Add credits under Usage in Settings, or choose your own key or your ChatGPT or Claude plan.',
  atOnce: 'Maxelle models are already writing two replies for you. Wait for one to finish.',
  rate: 'Too many requests to Maxelle models. Wait a minute.',
  dayEach:
    'You reached today’s limit of Maxelle models. Try again tomorrow, or choose your own key or plan in Settings.',
  dayAll:
    'Maxelle models reached today’s limit. Choose your own key or plan in Settings, or try tomorrow.',
  tooLarge: 'This conversation is too long for Maxelle models.',
  busy: 'Maxelle models are busy. Try again in a moment.',
  declined: 'Maxelle models declined to answer this.',
  slow: 'Maxelle models took too long.',
  failed: 'Maxelle models did not answer. Try again.',
} as const;

export interface ChatPart {
  text?: string;
  /** Reasoning, not part of the reply. */
  thought?: true;
  /** A JPEG, base64. */
  image?: string;
  call?: { id?: string; name: string; args: Record<string, unknown> };
  result?: { id?: string; name: string; text: string; failed?: true };
  /** Google's own mark, which it needs back with the same part. */
  signature?: string;
}
export interface ChatRequest {
  model: string;
  effort?: string;
  system?: string;
  thread: { role: 'user' | 'model'; parts: ChatPart[] }[];
  tools?: { name: string; description: string; inputSchema: Record<string, unknown> }[];
}
