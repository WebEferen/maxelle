import * as core from '@maxelle/core';
import type { CalendarService, Workspace } from '@maxelle/core';

export type CalendarSwitch = 'apple' | 'write' | 'google';
export interface CalendarHost {
  current(): Workspace;
  commit(change: (workspace: Workspace) => Workspace): Promise<void>;
  request(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>): Promise<unknown>;
  /** Draws what changed, when the calendar or the home page is open. */
  changed(): void;
  /** Apple Calendar is on a Mac only. */
  mac: boolean;
}
export interface Connection {
  id: string;
  name: string;
}

const every = 10 * 60_000;
/** A longer pause between two looks at the clock means the computer was asleep. */
const slept = 2 * 60_000;
const rows = [
  ['apple', 'apple-calendar'],
  ['google', 'google-calendar'],
] as const;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

/** Keeps the connected calendars and Maxelle's own one in step while a switch is on. */
export class CalendarSync {
  connected = new Map<CalendarService, Connection>();
  /** One quiet line for the calendar page. Old events stay while there is one. */
  problem = '';
  private readonly host: CalendarHost;
  private readonly now: () => number;
  private running: Promise<void> | undefined;
  private again = false;
  private ask = false;
  private readAt = 0;
  private lookedAt = 0;
  private written: Workspace['events'] | undefined;

  constructor(host: CalendarHost, now = () => Date.now()) {
    this.host = host;
    this.now = now;
  }

  private get switches() {
    const found = this.host.current().calendars ?? {};
    return this.host.mac
      ? found
      : { ...found, apple: undefined, write: undefined as true | undefined };
  }
  private get on(): boolean {
    const { apple, write, google } = this.switches;
    return !!(apple || write || google);
  }

  async connections(): Promise<void> {
    const list = record(await this.host.request('GET', '/v1/integrations')).integrations;
    this.connected = new Map(
      (Array.isArray(list) ? list.map(record) : []).flatMap((entry) =>
        entry.provider === 'apple-calendar' || entry.provider === 'google-calendar'
          ? [[entry.provider, { id: String(entry.id), name: String(entry.name) }] as const]
          : [],
      ),
    );
  }

  /** Reads and writes now. One round runs at a time, and a call during one adds one more. */
  run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.round();
      } while (this.again);
    })().finally(() => (this.running = undefined));
    return this.running;
  }

  /** Called often. Reads when it is time, and writes soon after own events changed. */
  tick(): Promise<void> {
    const now = this.now();
    const woke = !!this.lookedAt && now - this.lookedAt > slept;
    this.lookedAt = now;
    if (!this.on) return Promise.resolve();
    if (woke || now - this.readAt >= every) return this.run();
    return this.ownChanged();
  }

  ownChanged(): Promise<void> {
    if (!this.switches.write || this.host.current().events === this.written)
      return Promise.resolve();
    return this.run();
  }

  async set(key: CalendarSwitch, value: boolean): Promise<void> {
    await this.host.commit((state) => {
      const calendars = { ...state.calendars };
      if (value) calendars[key] = true;
      else delete calendars[key];
      const next = { ...state, calendars };
      const service = rows.find(([name]) => name === key)?.[1];
      return !value && service && calendars.device
        ? core.dropOutside(next, `${calendars.device}:${service}`)
        : next;
    });
    this.problem = '';
    this.host.changed();
    if (!value) return;
    // The person is here to answer what macOS asks.
    this.ask = true;
    if (key === 'write') this.written = undefined;
    await this.run();
  }

  private async round(): Promise<void> {
    const ask = this.ask;
    this.ask = false;
    this.readAt = this.now();
    if (!this.on) return;
    let problem = '';
    const failed = (error: unknown) => {
      problem ||= (error instanceof Error ? error.message : String(error))
        .replace(/^Error: /, '')
        .replace(/ \(\d{3}\)$/, '');
    };
    try {
      await this.connections();
    } catch (error) {
      failed(error);
      return this.report(problem);
    }
    if (this.switches.write && this.connected.has('apple-calendar'))
      await this.write(ask).catch(failed);
    for (const [key, service] of rows) {
      if (!this.switches[key]) continue;
      if (!this.connected.has(service)) await this.drop(service);
      else await this.read(key, service, ask).catch(failed);
    }
    this.report(problem);
  }

  private report(problem: string): void {
    this.problem = problem;
    this.host.changed();
  }

  private async write(ask: boolean): Promise<void> {
    for (let batch = 0; batch < 6; batch++) {
      const events = this.host.current().events;
      this.written = events;
      const answer = record(
        await this.host.request('POST', '/v1/calendar/write', {
          ask,
          events: events.map(({ id, title, date, start, end }) => ({
            id,
            title,
            date,
            start,
            end,
          })),
        }),
      );
      if (!answer.more) return;
    }
  }

  private async read(
    key: 'apple' | 'google',
    service: CalendarService,
    ask: boolean,
  ): Promise<void> {
    const answer = record(
      await this.host.request('POST', '/v1/calendar/read', {
        service,
        ask,
        own: this.host.current().events.map(({ id }) => id),
      }),
    );
    const device = record(answer.device) as { id: string; name: string };
    await this.host.commit((state) => {
      // Turned off while this was being read.
      if (!state.calendars?.[key]) return state;
      const known =
        state.calendars.device === device.id
          ? state
          : { ...state, calendars: { ...state.calendars, device: device.id } };
      return core.setOutside(known, {
        id: '',
        device,
        service,
        at: new Date(this.now()).toISOString(),
        events: answer.events as core.OutsideEvent[],
      });
    });
    this.host.changed();
  }

  private async drop(service: CalendarService): Promise<void> {
    const { device } = this.switches;
    if (device) await this.host.commit((s) => core.dropOutside(s, `${device}:${service}`));
  }
}
