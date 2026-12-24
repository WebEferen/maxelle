/** Models that run on this computer: what the app knows of them and the buttons for them. */
import type { LocalState } from './views/local-models.js';
import { suggestedModels } from './views/local-models.js';

interface Host {
  request(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>): Promise<unknown>;
  /** The list is on the screen now. */
  visible(): boolean;
  changed(): void;
  /** Replies come from this Ollama model from now on. */
  use(model: string): Promise<void>;
  modal(title: string, body: string): void;
  close(): void;
  open(url: string): Promise<void>;
  confirmRemoval(model: string): string;
}

const busy = (view: LocalState) =>
  view.models.some(({ state }) => state === 'downloading') ||
  Boolean(view.ollama.pull && !view.ollama.pull.error);

export class LocalModelsControl {
  readonly #host: Host;
  #view: LocalState | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #watching = false;
  #seen = '';

  constructor(host: Host) {
    this.#host = host;
  }

  get view(): LocalState | undefined {
    return this.#view;
  }

  async read(): Promise<LocalState> {
    this.#view = (await this.#host.request('GET', '/v1/local/models')) as LocalState;
    return this.#view;
  }

  /** Keeps the list fresh while it is shown, quickly while something downloads. */
  watch(): void {
    if (this.#watching) return;
    this.#watching = true;
    void this.#tick();
  }

  async #tick(): Promise<void> {
    clearTimeout(this.#timer);
    const view = await this.read().catch(() => undefined);
    if (!this.#host.visible()) {
      this.#watching = false;
      return;
    }
    const next = JSON.stringify(view ?? null);
    if (next !== this.#seen) {
      this.#seen = next;
      this.#host.changed();
    }
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#tick(), view && busy(view) ? 800 : 8000);
  }

  async action(action: string, id: string): Promise<void> {
    const post = (path: string, body: Record<string, unknown>) =>
      this.#host.request('POST', '/v1/local/' + path, body);
    const model = /^local-(download|pause|delete)$/.exec(action)?.[1];
    if (model) await post('models/' + id, { action: model === 'delete' ? 'remove' : model });
    else if (action === 'local-pull') {
      if (suggestedModels.some((entry) => entry.name === id) || this.#view?.ollama.pull)
        await post('ollama', { action: 'pull', model: id });
    } else if (action === 'local-stop') await post('ollama', { action: 'stop' });
    else if (action === 'local-remove') {
      this.#host.modal('Remove ' + id, this.#host.confirmRemoval(id));
      return;
    } else if (action === 'local-remove-confirmed') {
      await post('ollama', { action: 'remove', model: id });
      this.#host.close();
    } else if (action === 'local-use') await this.#host.use(id);
    else if (action === 'local-site') return this.#host.open('https://ollama.com/download');
    await this.#tick();
    this.#host.changed();
  }
}
