import * as core from '@maxelle/core';
import type {
  CalendarService,
  GoesService,
  OutsideAgenda,
  ServiceQuestion,
  Workspace,
} from '@maxelle/core';

export type CalendarSwitch = 'apple' | 'write' | 'google' | 'toGoogle';
export interface CalendarHost {
  current(): Workspace;
  commit(change: (workspace: Workspace) => Workspace): Promise<void>;
  request(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>): Promise<unknown>;
  /** Draws what changed, when the calendar or the home page is open. */
  changed(): void;
  /** Apple Calendar is on a Mac only. */
  mac: boolean;
  /** One line about something that happened to a copy. */
  say(line: string): void;
  /** Google asks about an event the person just saved. */
  asked(asked: AskedEvent): void;
}
/** An event as the person left it in an outside calendar. */
export interface Theirs {
  title: string;
  date: string;
  start: string;
  end: string;
}
/** A question of Google and the event of Maxelle it is about. */
export interface AskedEvent {
  id: string;
  question: ServiceQuestion;
}
interface Answer {
  device?: { id: string; name: string };
  copies?: { id: string; was: string; ref?: string }[];
  changed?: (Theirs & { id: string })[];
  asks?: string[];
  asked?: AskedEvent[];
  declined?: { id: string; made: boolean }[];
  removed?: string[];
  more?: boolean;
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
  private marks: Workspace['goes'];
  /** Events saved on this device. It writes them at once, any other one leaves that a moment. */
  readonly made = new Set<string>();
  /** When an event this device holds back for another one is due. */
  private heldUntil = 0;
  private readonly keeping = { apple: new Set<string>(), google: new Set<string>() };
  /** Copies the person changed in their calendar, by event. */
  readonly changed = {
    apple: new Map<string, Theirs>(),
    google: new Map<string, Theirs>(),
  };
  /** Events Google has asked about. */
  asks: string[] = [];

  constructor(host: CalendarHost, now = () => Date.now()) {
    this.host = host;
    this.now = now;
  }

  private get switches() {
    const found = { ...this.host.current().calendars };
    if (!this.host.mac) {
      delete found.apple;
      delete found.write;
    }
    return found;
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
    if (woke || now - this.readAt >= every) return this.run();
    if (this.heldUntil && now >= this.heldUntil) return this.run();
    return this.ownChanged();
  }

  ownChanged(): Promise<void> {
    const { events, goes } = this.host.current();
    if (events === this.written && goes === this.marks) return Promise.resolve();
    // Nothing to write anywhere: the next round is soon enough.
    if (!this.switches.write && !goes?.length) return Promise.resolve();
    return this.run();
  }

  /** The person saved marks here, so macOS may ask them now. */
  saved(ids: readonly string[], ask: boolean): Promise<void> {
    for (const id of ids) this.made.add(id);
    this.ask ||= ask;
    return this.run();
  }

  keepMine(service: GoesService, id: string): Promise<void> {
    this.keeping[service].add(id);
    this.changed[service].delete(id);
    return this.run();
  }

  /** Runs the act that waits for this event again, so that Google's question can be shown. */
  async review(id: string): Promise<AskedEvent | undefined> {
    const answer = await this.google({ review: id });
    this.host.changed();
    return answer.asked?.find((entry) => entry.id === id);
  }

  /** The person's click on one of Google's own choices. */
  async answer(question: string, choice: string): Promise<AskedEvent | undefined> {
    const answer = await this.google({ answer: { question, choice } });
    this.host.changed();
    return answer.asked?.[0];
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
    // The person is here to answer what macOS asks.
    this.ask ||= value;
    if (key === 'write') this.written = undefined;
    await this.run();
  }

  private async round(): Promise<void> {
    const ask = this.ask;
    this.ask = false;
    this.readAt = this.now();
    this.heldUntil = 0;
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
    const { events, goes } = this.host.current();
    this.written = events;
    this.marks = goes;
    if (
      this.host.mac &&
      this.connected.has('apple-calendar') &&
      (this.switches.write || goes?.some((one) => one.apple !== undefined || one.appleCopy))
    )
      await this.writeApple(ask).catch(failed);
    if (
      this.connected.has('google-calendar') &&
      goes?.some((one) => one.google !== undefined || one.googleCopy)
    )
      await this.google({}).then((answer) => {
        const asked = answer.asked?.find(({ id }) => this.made.has(id));
        if (asked) this.host.asked(asked);
      }, failed);
    for (const [key, service] of rows) {
      if (!this.switches[key]) await this.offer(service);
      else if (!this.connected.has(service)) await this.drop(service);
      else await this.read(key, service, ask).catch(failed);
    }
    this.report(problem);
  }

  private report(problem: string): void {
    this.problem = problem;
    this.host.changed();
  }

  /** The events as one service needs them told. */
  private items(service: GoesService) {
    const state = this.host.current();
    const me = state.calendars?.device;
    const write = !!this.switches.write;
    return state.events.map(({ id, title, date, start, end }) => {
      const goes = core.goesOf(state, id);
      const copy = goes?.[`${service}Copy`];
      const marked = goes?.[service] === true;
      const due = marked ? Date.parse(goes.at) + core.writerGrace : 0;
      const held = !copy && !this.made.has(id) && due > this.now();
      if (held) this.heldUntil = this.heldUntil ? Math.min(this.heldUntil, due) : due;
      return {
        id,
        title,
        date,
        start,
        end,
        want: service === 'apple' ? (goes?.apple ?? (write || undefined)) : goes?.google,
        marked,
        other: held || (!!copy && copy.by !== me),
      };
    });
  }

  private async writeApple(ask: boolean): Promise<void> {
    for (let batch = 0; batch < 6; batch++) {
      const keep = [...this.keeping.apple];
      const answer = (await this.host.request('POST', '/v1/calendar/write', {
        ask,
        switched: !!this.switches.write,
        keep,
        events: this.items('apple'),
      })) as Answer;
      for (const id of keep) this.keeping.apple.delete(id);
      await this.note('apple', answer);
      if (!answer.more) return;
    }
  }

  private async google(step: {
    review?: string;
    answer?: { question: string; choice: string };
  }): Promise<Answer> {
    const keep = [...this.keeping.google];
    const answer = (await this.host.request('POST', '/v1/calendar/google', {
      ...step,
      keep,
      events: this.items('google'),
    })) as Answer;
    for (const id of keep) this.keeping.google.delete(id);
    await this.note('google', answer);
    return answer;
  }

  /** Puts what the computer holds now into the marks, where the other devices see it. */
  private async note(service: GoesService, answer: Answer): Promise<void> {
    const by = answer.device?.id;
    if (!by) return;
    this.changed[service] = new Map((answer.changed ?? []).map((one) => [one.id, one]));
    if (service === 'google') this.asks = answer.asks ?? [];
    const copies = answer.copies ?? [];
    const held = new Set(copies.map(({ id }) => id));
    const given = [...(answer.declined ?? []).map(({ id }) => id), ...(answer.removed ?? [])];
    await this.host.commit((state) => {
      let next =
        state.calendars?.device === by
          ? state
          : { ...state, calendars: { ...state.calendars, device: by } };
      for (const { id, was, ref } of copies)
        next = core.noteCopy(next, id, service, { by, was, ...(ref ? { ref } : {}) });
      for (const goes of next.goes ?? [])
        if (goes[`${service}Copy`]?.by === by && !held.has(goes.id))
          next = core.noteCopy(next, goes.id, service, null);
      for (const id of given)
        next = core.markGoes(next, id, { [service]: false }, new Date(this.now()).toISOString());
      return next;
    });
    for (const { made } of answer.declined ?? [])
      this.host.say(made ? 'Google Calendar was left as it is.' : 'Not added to Google Calendar.');
    if (answer.removed?.length)
      this.host.say('Removed in Google Calendar, so Maxelle no longer adds it there.');
  }

  private async read(
    key: 'apple' | 'google',
    service: CalendarService,
    ask: boolean,
  ): Promise<void> {
    const state = this.host.current();
    const answer = record(
      await this.host.request('POST', '/v1/calendar/read', {
        service,
        ask,
        own: state.events.map(({ id }) => id),
        hide: (state.goes ?? []).flatMap(({ googleCopy }) =>
          googleCopy?.ref ? [googleCopy.ref] : [],
        ),
      }),
    );
    if (Array.isArray(answer.changed))
      this.changed[key] = new Map(
        (answer.changed as (Theirs & { id: string })[]).map((one) => [one.id, one]),
      );
    await this.publish(
      answer.device as OutsideAgenda['device'],
      service,
      answer.events as core.OutsideEvent[],
      key,
    );
    this.host.changed();
  }

  private publish(
    device: OutsideAgenda['device'],
    service: CalendarService,
    events: core.OutsideEvent[],
    shown?: 'apple' | 'google',
  ): Promise<void> {
    return this.host.commit((state) => {
      // Turned off while this was being read.
      if (shown && !state.calendars?.[shown]) return state;
      const known =
        state.calendars?.device === device.id
          ? state
          : { ...state, calendars: { ...state.calendars, device: device.id } };
      return core.setOutside(known, {
        id: '',
        device,
        service,
        at: new Date(this.now()).toISOString(),
        events,
        ...(service === 'apple-calendar' && state.calendars?.write ? { adds: true as const } : {}),
      });
    });
  }

  /** Tells the phone that this computer can add to a calendar it does not show. */
  private async offer(service: CalendarService): Promise<void> {
    if (!this.connected.has(service)) return this.drop(service);
    const state = this.host.current();
    const id = state.calendars?.device;
    if (!id || (service === 'apple-calendar' && !this.host.mac)) return;
    const name = state.outside?.find((entry) => entry.device.id === id)?.device.name;
    await this.publish({ id, name: name ?? 'Computer' }, service, []);
  }

  private async drop(service: CalendarService): Promise<void> {
    const { device } = this.switches;
    if (device) await this.host.commit((s) => core.dropOutside(s, `${device}:${service}`));
  }
}
