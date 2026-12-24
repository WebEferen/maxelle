/** The models of an Ollama the person installed. Ollama downloads and keeps them itself. */
import { ApiError } from '../integrations/errors.js';

const host = 'http://127.0.0.1:11434';
const named = /^[a-z0-9][a-z0-9._/-]{0,80}(?::[a-z0-9._-]{1,40})?$/i;

interface Client {
  list(): Promise<{ models: { name: string; size: number; remote_host?: string }[] }>;
  pull(request: {
    model: string;
    stream: true;
  }): Promise<AsyncIterable<{ digest?: string; total?: number; completed?: number }>>;
  delete(request: { model: string }): Promise<unknown>;
  abort(): void;
}

export interface OllamaState {
  running: boolean;
  models: { name: string; bytes: number }[];
  pull?: { model: string; received: number; total: number; error?: string };
}

const load = async (): Promise<Client> => {
  const { Ollama } = await import('ollama');
  return new Ollama({ host }) as unknown as Client;
};

export function createLocalOllama(open: () => Promise<Client> = load) {
  let pull: (NonNullable<OllamaState['pull']> & { client: Client }) | undefined;

  const model = (value: unknown): string => {
    if (typeof value !== 'string' || !named.test(value) || /[-:]cloud(?:$|:)/i.test(value))
      throw new ApiError(400, 'Choose a model that runs on this computer.');
    return value;
  };
  const stopped = 'The download stopped. Start it again to go on where it was.';

  async function follow(current: NonNullable<typeof pull>): Promise<void> {
    const parts = new Map<string, { total: number; completed: number }>();
    const stream = await current.client.pull({ model: current.model, stream: true });
    for await (const { digest, total = 0, completed = 0 } of stream) {
      if (!digest) continue;
      parts.set(digest, { total, completed });
      const all = [...parts.values()];
      current.total = all.reduce((sum, part) => sum + part.total, 0);
      current.received = all.reduce((sum, part) => sum + part.completed, 0);
    }
  }

  return {
    async state(): Promise<OllamaState> {
      const shown = pull && {
        model: pull.model,
        received: pull.received,
        total: pull.total,
        ...(pull.error ? { error: pull.error } : {}),
      };
      try {
        const { models } = await (await open()).list();
        return {
          running: true,
          models: models
            .filter((entry) => !entry.remote_host && !/[-:]cloud(?:$|:)/i.test(entry.name))
            .map(({ name, size }) => ({ name, bytes: size })),
          ...(shown ? { pull: shown } : {}),
        };
      } catch {
        return { running: false, models: [], ...(shown ? { pull: shown } : {}) };
      }
    },
    async pull(name: unknown): Promise<void> {
      const wanted = model(name);
      if (pull && !pull.error) throw new ApiError(409, 'Another model is downloading already.');
      const current = { model: wanted, received: 0, total: 0, client: await open() };
      pull = current;
      void follow(current).then(
        () => pull === current && (pull = undefined),
        () => pull === current && (pull = { ...current, error: stopped }),
      );
    },
    stop(): void {
      const current = pull;
      pull = undefined;
      current?.client.abort();
    },
    async remove(name: unknown): Promise<void> {
      await (await open()).delete({ model: model(name) });
    },
  };
}
export type LocalOllama = ReturnType<typeof createLocalOllama>;
