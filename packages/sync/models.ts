/** Models on our own account, for Premium and Ultimate. The service and the apps both read them here. */
export const maxelleModels = [
  {
    id: 'auto',
    name: 'Automatic',
    description: 'a fast model, and a stronger one when the work needs it',
    isDefault: true,
    efforts: [],
  },
  {
    id: 'fast',
    name: 'Fast',
    description: 'uses the least of your plan',
    isDefault: false,
    efforts: [],
  },
  {
    id: 'strong',
    name: 'Strong',
    description: 'for hard work, uses your plan faster',
    isDefault: false,
    efforts: [],
  },
] as const;
/** What runs a request. The app turns `auto` into one of these for each piece of work. */
export type Strength = 'fast' | 'strong';
/** The choice behind a saved one. Before the plan quota the names of Gemini models were saved. */
export const strengthOf = (model: string): Strength | 'auto' | undefined =>
  model === 'auto' || model === 'gemini-3.8-flash'
    ? 'auto'
    : model === 'fast' || model === 'gemini-3.5-flash-lite'
      ? 'fast'
      : model === 'strong'
        ? 'strong'
        : undefined;

/** Everything the service says about these models. Only these texts reach the person. */
export const maxelleSays = {
  unavailable: 'Models of your Maxelle plan are not available right now.',
  plan: 'Models are part of Maxelle Premium and Ultimate.',
  signIn: 'Sign in to your Maxelle account to use your plan.',
  credits:
    'Your Maxelle plan has too little left for this. Add credits under Usage in Settings, or choose your own key or account.',
  atOnce: 'Your Maxelle plan is already writing two replies. Wait for one to finish.',
  rate: 'Too many requests to your Maxelle plan. Wait a minute.',
  dayEach:
    'You reached today’s limit of your Maxelle plan. Try again tomorrow, or choose your own key or account in Settings.',
  dayAll:
    'Maxelle models reached today’s limit. Choose your own key or account in Settings, or try tomorrow.',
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
  /** The provider's own mark, which it needs back with the same part. */
  signature?: string;
}
export interface ChatRequest {
  model: string;
  effort?: string;
  system?: string;
  thread: { role: 'user' | 'model'; parts: ChatPart[] }[];
  tools?: { name: string; description: string; inputSchema: Record<string, unknown> }[];
}
