import type { FoundUpdate } from '../bridge/platform.js';

export interface UpdateHost {
  version(): Promise<string>;
  check(): Promise<FoundUpdate>;
  download(): Promise<void>;
  install(): Promise<void>;
  /** Shows the page with installers. */
  openPage(): Promise<void>;
  automatic(): boolean;
  changed(): void;
  /** Said once for each version. */
  announce(text: string): void;
}
export interface UpdateState {
  phase: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'failed';
  current: string;
  version: string;
  notes: string;
  installs: boolean;
  message: string;
}

const hour = 3_600_000;

/** Looks for a new version now and then. Nothing restarts without a click. */
export class Updates {
  state: UpdateState = {
    phase: 'idle',
    current: '',
    version: '',
    notes: '',
    installs: false,
    message: '',
  };
  private announced = '';
  private running: Promise<void> | undefined;
  private readonly host: UpdateHost;

  constructor(host: UpdateHost) {
    this.host = host;
  }

  start(): void {
    this.host
      .version()
      .then((current) => this.set({ current }))
      .catch(() => {});
    setTimeout(() => void this.check(false), 15_000);
    setInterval(() => void this.check(false), 6 * hour);
  }

  private set(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch };
    this.host.changed();
  }

  /** `asked` is a click in Settings. A quiet check says nothing when it fails. */
  check(asked: boolean): Promise<void> {
    this.running ??= this.look(asked).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async look(asked: boolean): Promise<void> {
    const before = this.state;
    if (before.phase === 'ready') return;
    if (asked) this.set({ phase: 'checking', message: '' });
    let found: FoundUpdate;
    try {
      found = await this.host.check();
    } catch (error) {
      if (asked) this.set({ phase: 'failed', message: String(error).replace(/^Error: /, '') });
      return;
    }
    if (!found.version) return this.set({ ...found, phase: 'current' });
    this.set({ ...found, phase: 'available' });
    if (found.installs && this.host.automatic()) await this.download();
    if (this.announced === found.version) return;
    this.announced = found.version;
    this.host.announce(
      this.state.phase === 'ready'
        ? `Maxelle ${found.version} is ready. Restart when it suits you.`
        : `Maxelle ${found.version} is available.`,
    );
  }

  private async download(): Promise<void> {
    this.set({ phase: 'downloading', message: '' });
    try {
      await this.host.download();
      this.set({ phase: 'ready' });
    } catch (error) {
      this.set({ phase: 'available', message: String(error).replace(/^Error: /, '') });
    }
  }

  /** The one button: gets the version, or restarts into it. */
  async act(): Promise<void> {
    const { phase, installs } = this.state;
    if (phase === 'available') return installs ? this.download() : this.host.openPage();
    if (phase === 'ready') await this.host.install();
  }
}
