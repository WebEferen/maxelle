/** A JPEG, base64. */
export interface ModelPicture {
  name: string;
  data: string;
}
export interface ModelMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  images?: ModelPicture[];
}
export const cannotSee = 'This model cannot see pictures. Choose another one in Settings.';
export const picturesIn = (messages: readonly ModelMessage[]): ModelPicture[] =>
  messages.flatMap((message) => message.images ?? []);
/** Older pictures are left out for a model without sight. One just sent is worth an error. */
export function withoutPictures(messages: readonly ModelMessage[]): ModelMessage[] {
  if (messages.findLast((message) => message.role === 'user')?.images) throw new Error(cannotSee);
  return messages.map(({ role, content }) => ({ role, content }));
}

export const efforts = ['minimal', 'low', 'medium', 'high'] as const;
export type Effort = (typeof efforts)[number];

export interface ModelTurn {
  provider: string;
  model: string;
  effort?: Effort;
  messages: ModelMessage[];
}

export interface ModelReply {
  text: string;
}

export interface ToolResult {
  text: string;
  /** JPEG, base64. */
  image?: string;
  failed?: boolean;
}
/** Tools for one task: called directly by API adapters, over MCP by vendor CLIs. */
export interface ToolAccess {
  url: string;
  token: string;
  list: readonly { name: string; description: string; inputSchema: Record<string, unknown> }[];
  call(name: string, args: Record<string, unknown>): Promise<ToolResult>;
}

export interface ModelContext {
  apiKey?: string;
  signal: AbortSignal;
  tools?: ToolAccess;
  /** Lets the model search the web, where the provider can. Gets each search it makes. */
  onSearch?: (query: string) => void;
  /** Gets the whole reasoning so far, as far as the provider shows it. OpenAI's API does not. */
  onThought?: (text: string) => void;
  /** Gets the whole reply so far, each time it grows. Not every provider can report it. */
  onText?: (text: string) => void;
  /** Gets the tokens of each request, where the provider counts them. */
  onUsage?: (tokens: number) => void;
}

/** Joins separate pieces of reasoning and reports the whole each time. */
export function thinkingAloud(report: ModelContext['onThought']) {
  let whole = '';
  return {
    grow: (more: string) => {
      if (more) report?.((whole += more));
    },
    add: (piece: string) => {
      if (piece.trim()) report?.((whole += (whole ? '\n\n' : '') + piece.trim()));
    },
    part: () => {
      if (whole) whole += '\n\n';
    },
  };
}

export interface ModelAdapter {
  readonly id: string;
  generate(turn: ModelTurn, context: ModelContext): Promise<string>;
}

export interface ModelRegistry {
  ids(): string[];
  reply(value: unknown, context?: Partial<ModelContext>): Promise<ModelReply>;
}

const idPattern = /^[a-z][a-z0-9-]{0,48}$/;
const modelPattern = /^[a-zA-Z0-9_.:/[\]-]{1,160}$/;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decodeMessage(value: unknown): ModelMessage {
  if (
    !record(value) ||
    typeof value.content !== 'string' ||
    !value.content.trim() ||
    (value.role !== 'system' && value.role !== 'user' && value.role !== 'assistant')
  ) {
    throw new Error('Invalid message in conversation.');
  }
  if (value.images === undefined) return { role: value.role, content: value.content };
  const images: unknown[] = Array.isArray(value.images) ? value.images : [];
  if (!images.length || images.length > 8 || !images.every(picture))
    throw new Error('Invalid message in conversation.');
  return { role: value.role, content: value.content, images };
}
const picture = (value: unknown): value is ModelPicture =>
  record(value) &&
  typeof value.name === 'string' &&
  typeof value.data === 'string' &&
  value.data.length <= 6_000_000;

export function validateTurn(value: unknown): ModelTurn {
  if (
    !record(value) ||
    typeof value.provider !== 'string' ||
    !idPattern.test(value.provider) ||
    typeof value.model !== 'string' ||
    !modelPattern.test(value.model)
  ) {
    throw new Error('Invalid provider or model.');
  }
  const effort = efforts.find((level) => level === value.effort);
  if (value.effort !== undefined && !effort) throw new Error('Invalid effort.');
  if (!Array.isArray(value.messages) || !value.messages.length || value.messages.length > 96) {
    throw new Error('Send between 1 and 96 messages.');
  }
  const messages = value.messages.map(decodeMessage);
  const bytes = messages.reduce((total, message) => total + Buffer.byteLength(message.content), 0);
  if (bytes > 160000) throw new Error('Conversation exceeds the context limit.');
  return {
    provider: value.provider,
    model: value.model,
    messages,
    ...(effort ? { effort } : {}),
  };
}

// Credentials and cancellation belong to the host, separate from the persisted turn.
/** `more` finds adapters that can come and go while the app runs. */
export function createRegistry(
  adapters: readonly ModelAdapter[],
  more: (id: string) => ModelAdapter | undefined = () => undefined,
): ModelRegistry {
  const available = new Map<string, ModelAdapter>();
  for (const adapter of adapters) {
    if (
      !idPattern.test(adapter.id) ||
      typeof adapter.generate !== 'function' ||
      available.has(adapter.id)
    ) {
      throw new Error('Invalid or duplicate model adapter.');
    }
    available.set(adapter.id, adapter);
  }
  return {
    ids: () => [...available.keys()],
    async reply(request, { apiKey, signal, tools, onText, onSearch, onThought, onUsage } = {}) {
      const turn = validateTurn(request);
      const adapter = available.get(turn.provider) ?? more(turn.provider);
      if (!adapter) throw new Error('Unknown provider.');
      const text = await adapter.generate(turn, {
        ...(apiKey === undefined ? {} : { apiKey }),
        ...(tools === undefined ? {} : { tools }),
        ...(onText === undefined ? {} : { onText }),
        ...(onSearch === undefined ? {} : { onSearch }),
        ...(onThought === undefined ? {} : { onThought }),
        ...(onUsage === undefined ? {} : { onUsage }),
        signal: signal ?? AbortSignal.timeout(90_000),
      });
      if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 512_000) {
        throw new Error('Provider returned no usable text.');
      }
      return { text };
    },
  };
}
