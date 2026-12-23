import { setConnect, type MessageConnect, type Workspace } from '@maxelle/core';
import {
  isObject,
  type Access,
  type ConnectorCatalogEntry,
  type FoundProgram,
} from '@maxelle/integrations/contracts';
import { isFoundProgram } from './integration-responses.js';
import {
  catalogNow,
  knownServices,
  linkProgram,
  linkService,
  stopped,
  type Credential,
  type Request,
  type Target,
} from './link-service.js';

export interface Option extends Target {
  about: string;
  /** A package that would run on this computer. It has no address. */
  program?: FoundProgram;
}
export interface ConnectProgress {
  phase: 'looking' | 'choose' | 'ready' | 'waiting' | 'working' | 'done' | 'failed';
  options: Option[];
  target?: Target;
  program?: FoundProgram;
  /** The catalogue's own words and logo, when it knows the service. */
  known?: ConnectorCatalogEntry;
  access?: Access;
  /** The service also takes a key, for people who prefer one. */
  takesKey: boolean;
  /** Shown while something runs, after it worked, or when it did not. */
  text: string;
}
interface Host {
  request: Request;
  commit(reduce: (state: Workspace) => Workspace): Promise<void>;
  changed(roomId: string): void;
  installed(): void;
}
interface Entry {
  roomId: string;
  wanted: Pick<MessageConnect, 'service' | 'url'>;
  progress: ConnectProgress;
  catalog: readonly ConnectorCatalogEntry[];
  run: number;
  /** An install that was stopped still has to take its program away before the next one. */
  installing?: Promise<void>;
}
const accesses: readonly string[] = ['open', 'sign-in', 'own-app', 'key'];
const isAccess = (value: unknown): value is Access =>
  typeof value === 'string' && accesses.includes(value);
const words = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Connects services from inside a conversation. Keys go straight to the local service. */
export class Connects {
  readonly #entries = new Map<string, Entry>();
  readonly #host: Host;
  constructor(host: Host) {
    this.#host = host;
  }

  of(messageId: string): ConnectProgress | undefined {
    return this.#entries.get(messageId)?.progress;
  }

  start(roomId: string, messageId: string, wanted: Entry['wanted']): void {
    const entry: Entry = {
      roomId,
      wanted,
      catalog: [],
      run: 0,
      progress: { phase: 'looking', options: [], takesKey: false, text: '' },
    };
    this.#entries.set(messageId, entry);
    void this.#attempt(entry, () => this.#look(entry));
  }

  async action(action: string, id: string): Promise<void> {
    const [messageId, index] = id.split(':');
    const entry = this.#entries.get(messageId);
    if (action === 'connect-dismiss') {
      if (!entry) return;
      entry.run++;
      this.#entries.delete(messageId);
      await this.#host.commit((s) =>
        setConnect(s, entry.roomId, messageId, { state: 'dismissed' }),
      );
      return this.#host.changed(entry.roomId);
    }
    if (!entry) return;
    if (action === 'connect-stop') {
      entry.run++;
      return this.#set(entry, { phase: 'ready', text: '' });
    }
    if (action === 'connect-again') return this.start(entry.roomId, messageId, entry.wanted);
    if (action === 'connect-pick') {
      const option = entry.progress.options[Number(index)];
      if (option) await this.#attempt(entry, () => this.#pick(entry, option));
    }
    if (action === 'connect-key') this.#set(entry, { access: 'key' });
    if (action === 'connect-go')
      await this.#link(
        messageId,
        entry,
        entry.progress.access === 'open' ? { kind: 'none' } : { kind: 'sign-in' },
      );
  }

  async submit(form: HTMLFormElement): Promise<void> {
    const messageId = form.dataset.id ?? '';
    const entry = this.#entries.get(messageId);
    if (!entry) return;
    const data = new FormData(form);
    const text = (name: string) => String(data.get(name) ?? '').trim();
    // Nothing secret stays in the page while the connection is tested.
    form.reset();
    const { program } = entry.progress;
    if (program && entry.progress.phase === 'ready') {
      const settings = Object.fromEntries(
        program.settings
          .map(({ name }) => [name, text('env:' + name)])
          .filter(([, value]) => value),
      ) as Record<string, string>;
      const install = () => this.#run(messageId, entry, program, settings);
      return (entry.installing = entry.installing ? entry.installing.then(install) : install());
    }
    const address = text('address');
    if (address)
      return this.#attempt(entry, () =>
        this.#pick(entry, {
          provider: 'custom',
          name: entry.wanted.service,
          url: address,
        }),
      );
    await this.#link(
      messageId,
      entry,
      entry.progress.access === 'own-app'
        ? { kind: 'sign-in', clientId: text('clientId'), clientSecret: text('clientSecret') }
        : { kind: 'key', token: text('token') },
    );
  }

  #set(entry: Entry, change: Partial<ConnectProgress>): void {
    entry.progress = { ...entry.progress, ...change };
    this.#host.changed(entry.roomId);
  }

  async #attempt(entry: Entry, work: () => Promise<void>): Promise<void> {
    const run = ++entry.run;
    try {
      await work();
    } catch (error) {
      if (entry.run === run) this.#set(entry, { phase: 'failed', text: words(error) });
    }
  }

  async #look(entry: Entry): Promise<void> {
    const { service, url } = entry.wanted;
    const { catalog } = await catalogNow(this.#host.request);
    entry.catalog = catalog;
    const known = knownServices(catalog, service);
    if (known.length === 1) return this.#known(entry, known[0]);
    if (known.length)
      return this.#set(entry, {
        phase: 'choose',
        options: known.map(({ id, name, url, description }) => ({
          provider: id,
          name: name.replace(/ MCP$/, ''),
          url,
          about: description,
        })),
      });
    const options: Option[] = url
      ? [{ provider: 'custom', name: service, url, about: 'Address given in this conversation' }]
      : [];
    const answer = await this.#host
      .request('POST', '/v1/integrations/find', { query: service })
      .catch(() => undefined);
    const servers: unknown[] =
      isObject(answer) && Array.isArray(answer.servers) ? answer.servers : [];
    for (const server of servers)
      if (
        isObject(server) &&
        typeof server.url === 'string' &&
        typeof server.name === 'string' &&
        server.url !== url
      )
        options.push({
          provider: 'custom',
          name: server.name,
          url: server.url,
          about: typeof server.description === 'string' ? server.description : '',
        });
    const programs: unknown[] =
      isObject(answer) && Array.isArray(answer.programs) ? answer.programs : [];
    for (const program of programs.filter(isFoundProgram))
      options.push({
        provider: 'local',
        name: program.name,
        url: '',
        about: program.description,
        program,
      });
    this.#set(entry, { phase: 'choose', options });
  }

  #known(entry: Entry, known: ConnectorCatalogEntry): void {
    const { id, name, url, access, tokenHelp } = known;
    this.#set(entry, {
      phase: 'ready',
      known,
      program: undefined,
      target: { provider: id, name: name.replace(/ MCP$/, ''), url },
      access,
      takesKey: !!tokenHelp,
    });
  }

  async #pick(
    entry: Entry,
    { provider, name, url, program }: Target & { program?: FoundProgram },
  ): Promise<void> {
    if (program)
      return this.#set(entry, {
        phase: 'ready',
        known: undefined,
        program,
        target: { provider, name, url },
        access: undefined,
        takesKey: false,
        text: '',
      });
    const known = entry.catalog.find((item) => item.id === provider);
    if (known) return this.#known(entry, known);
    this.#set(entry, {
      phase: 'working',
      known: undefined,
      program: undefined,
      target: { provider, name, url },
      text: 'Checking the address',
    });
    const answer = await this.#host.request('POST', '/v1/integrations/access', { url });
    if (!isObject(answer) || !isAccess(answer.access))
      throw new Error('This server gave an unexpected answer.');
    this.#set(entry, { phase: 'ready', access: answer.access, takesKey: false, text: '' });
  }

  async #run(
    messageId: string,
    entry: Entry,
    { offer, name }: FoundProgram,
    settings: Record<string, string>,
  ): Promise<void> {
    const run = ++entry.run;
    const began = Date.now();
    this.#set(entry, { phase: 'working', text: 'Installing' });
    try {
      const detail = await linkProgram(this.#host.request, offer, settings, {
        starting: () => {
          if (entry.run !== run) return;
          const seconds = Math.round((Date.now() - began) / 1000);
          this.#set(entry, {
            text: `Downloading and starting, ${seconds} s. The first time can take a few minutes`,
          });
        },
        cancelled: () => entry.run !== run,
      });
      await this.#connected(messageId, entry, name, detail);
    } catch (error) {
      if (entry.run !== run || words(error) === stopped) return;
      this.#set(entry, { phase: 'ready', text: words(error) });
    }
  }

  async #connected(messageId: string, entry: Entry, service: string, detail: string) {
    await this.#host.commit((s) =>
      setConnect(s, entry.roomId, messageId, { state: 'connected', service }),
    );
    this.#set(entry, { phase: 'done', text: detail });
    this.#host.installed();
  }

  async #link(messageId: string, entry: Entry, credential: Credential): Promise<void> {
    const { target } = entry.progress;
    if (!target) return;
    const run = ++entry.run;
    this.#set(entry, { phase: 'working', text: 'Connecting' });
    try {
      const { detail } = await linkService(this.#host.request, target, credential, {
        waiting: () => {
          if (entry.run === run) this.#set(entry, { phase: 'waiting' });
        },
        cancelled: () => entry.run !== run,
      });
      await this.#connected(messageId, entry, target.name, detail);
    } catch (error) {
      if (entry.run !== run || words(error) === stopped) return;
      // The way in is known, so the same fields come back with the reason.
      this.#set(entry, { phase: 'ready', text: words(error) });
    }
  }
}
