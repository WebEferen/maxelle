/**
 * Reads the events of connected calendars for Maxelle's own calendar, and writes Maxelle's events to
 * Apple Calendar. Of an event only what the calendar shows is taken: no notes and no guests.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { calendarScripts, runScript, type ScriptRunner } from './apple.js';
import { isObject, type JsonObject } from './contracts.js';
import { ApiError } from './errors.js';
import type { GoogleOutcome, ServiceQuestion } from './google-act.js';
import { refusal, type McpConnection, type McpSource } from './mcp.js';

export interface ReadEvent {
  id: string;
  title: string;
  date: string;
  start: string;
  end: string;
  allDay?: true;
  calendar: string;
  place?: string;
  link?: string;
}
interface Raw {
  key: string;
  title: string;
  calendar: string;
  place: string;
  link: string;
  /** Instants of a timed event. */
  from: number;
  to: number;
  /** The first and the last day of an event that takes whole days. */
  days?: [string, string];
}

const past = 7;
const ahead = 60;
const most = 300;
const two = (value: number) => String(value).padStart(2, '0');
const dayKey = (date: Date) =>
  `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
const clock = (date: Date) => `${two(date.getHours())}:${two(date.getMinutes())}`;
const dayFrom = (now: Date, offset: number) =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
const words = (value: unknown, max: number) =>
  typeof value === 'string'
    ? value
        .replace(/[\s\x00-\x1f\x7f]+/g, ' ')
        .trim()
        .slice(0, max)
    : '';

/** One entry per day, so that the calendar only ever deals with a day and two clock times. */
export function byDay(events: readonly Raw[], now: Date): ReadEvent[] {
  const [first, last] = [dayKey(dayFrom(now, -past)), dayKey(dayFrom(now, ahead))];
  const found: ReadEvent[] = [];
  for (const event of events) {
    const from = new Date(event.from);
    const to = new Date(Math.max(event.to, event.from));
    const [opens, closes] = event.days ?? [
      dayKey(from),
      dayKey(new Date(Math.max(event.to - 1, event.from))),
    ];
    const [year, month, date] = opens.split('-').map(Number);
    for (let offset = 0; offset < 400; offset++) {
      const day = dayKey(new Date(year!, month! - 1, date! + offset));
      if (day > closes || day > last) break;
      if (day < first) continue;
      const starts = !event.days && day === opens;
      const ends = !event.days && day === closes;
      const start = starts ? clock(from) : '00:00';
      // An end at midnight belongs to the day before.
      const end = ends && dayKey(to) === day ? clock(to) : '23:59';
      const allDay = !!event.days || (!starts && !ends);
      found.push({
        id: `${event.key}#${day}`.slice(0, 300),
        title: event.title || 'No title',
        date: day,
        start: allDay ? '00:00' : start,
        end: allDay ? '23:59' : end,
        ...(allDay ? { allDay: true as const } : {}),
        calendar: event.calendar,
        ...(event.place ? { place: event.place } : {}),
        ...(event.link.startsWith('https://') ? { link: event.link } : {}),
      });
    }
  }
  const order = (a: ReadEvent, b: ReadEvent) =>
    (a.date + a.start + a.id).localeCompare(b.date + b.start + b.id);
  // With too many, what is still to come stays.
  const today = dayKey(now);
  const coming = found.filter(({ date }) => date >= today).sort(order);
  const gone = found
    .filter(({ date }) => date < today)
    .sort(order)
    .reverse();
  return [...coming, ...gone].slice(0, most).sort(order);
}

/** What this computer remembers: its own name for sync, and the copies it made. */
interface Kept {
  device: string;
  copies: Record<string, Copy>;
  google: Record<string, GoogleCopy>;
  /** Events Google has asked about. They wait until the person looks. */
  asked: Record<string, string>;
}
interface Fields {
  title: string;
  date: string;
  start: string;
  end: string;
}
interface Copy {
  uid: string;
  eid: string;
  hash: string;
  /** What was written. Copies made before this was noted have none. */
  was?: Fields | undefined;
  /** What the person made of it in the calendar. */
  theirs?: Fields | undefined;
  /** The same event was there already, so it is not ours to change or remove. */
  foreign?: true;
  /** Asked for on the event itself, so it goes when the event goes. */
  marked?: boolean;
}
interface GoogleCopy {
  id: string;
  was?: Fields | undefined;
  theirs?: Fields | undefined;
  foreign?: true;
}
interface Own extends Fields {
  id: string;
  /** Whether it belongs in that calendar. Without a word, what is there stays as it is. */
  want?: boolean | undefined;
  marked: boolean;
  /** Another device holds the copy, or still has the first go at making it. */
  other: boolean;
}

const writesAtOnce = 50;
const googleAtOnce = 20;
const title = (value: unknown) => words(value, 200) || 'No title';
const signature = ({ title, date, start, end }: Fields) => `${date} ${start}-${end} ${title}`;
const fields = ({ title, date, start, end }: Fields): Fields => ({ title, date, start, end });
const hashOf = ({ title, date, start, end }: Fields) =>
  createHash('sha256')
    .update(JSON.stringify([title, date, start, end]))
    .digest('hex')
    .slice(0, 24);
const fieldsBetween = (name: unknown, from: number, to: number): Fields => ({
  title: title(name),
  date: dayKey(new Date(from)),
  start: clock(new Date(from)),
  end: clock(new Date(to)),
});

function ownEvents(value: unknown): Own[] {
  if (!Array.isArray(value)) throw new ApiError(400, 'Expected the events.');
  return value.map((entry): Own => {
    const v: JsonObject = isObject(entry) ? entry : {};
    const [id, date, start, end] = [v.id, v.date, v.start, v.end].map((part) => words(part, 200));
    if (
      !id ||
      !/^\d{4}-\d\d-\d\d$/.test(date!) ||
      ![start, end].every((part) => /^\d\d:\d\d$/.test(part!))
    )
      throw new ApiError(400, 'One of the events is not valid.');
    return {
      id,
      title: title(v.title),
      date: date!,
      start: start!,
      end: end!,
      want: typeof v.want === 'boolean' ? v.want : undefined,
      marked: v.marked === true,
      other: v.other === true,
    };
  });
}
const names = (value: unknown) => new Set(Array.isArray(value) ? value.map(String) : []);
/** A copy the person changed, noted or settled against the event as it is now. */
function settle(copy: { was?: Fields | undefined; theirs?: Fields | undefined }, event: Fields) {
  if (!copy.theirs || signature(copy.theirs) !== signature(event)) return false;
  copy.was = copy.theirs;
  delete copy.theirs;
  return true;
}
const changedOnes = (copies: Record<string, { theirs?: Fields | undefined }>) =>
  Object.entries(copies).flatMap(([id, { theirs }]) => (theirs ? [{ id, ...theirs }] : []));

interface Op {
  kind: 'add' | 'update' | 'remove';
  key: string;
  /** Google's id of the copy. */
  id: string;
  event?: Fields;
}
interface Outcomes {
  asked: { id: string; question: ServiceQuestion }[];
  declined: { id: string; made: boolean }[];
  removed: string[];
}

export interface CalendarSyncOptions {
  dir: string;
  /** Stands in for osascript in tests. */
  runner?: ScriptRunner | undefined;
  now?: () => Date;
  /** The installed integration of Google Calendar, opened. Nothing when it is not connected. */
  google?: (
    signal: AbortSignal,
  ) => Promise<{ source: McpSource; client: McpConnection } | undefined>;
  connected: (provider: string) => boolean;
  /** The acts of Google Calendar, where Google may ask the person its own question first. */
  acts?: () => Promise<GoogleActs | undefined>;
}
export interface GoogleActs {
  start(call: { name: string; arguments: JsonObject }): Promise<GoogleOutcome>;
  answer(question: string, choice: string): Promise<GoogleOutcome>;
}

export function createCalendarSync({
  dir,
  runner,
  now = () => new Date(),
  google,
  connected,
  acts,
}: CalendarSyncOptions) {
  const file = join(dir, 'calendar.json');
  let kept: Kept | undefined;
  let turn: Promise<unknown> = Promise.resolve();
  /** Questions of Google that are open, by their id. */
  const questions = new Map<string, Op>();
  /** The file has one writer at a time. */
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = turn.then(work);
    turn = next.catch(() => {});
    return next;
  };

  async function load(): Promise<Kept> {
    if (kept) return kept;
    try {
      const value = JSON.parse(await readFile(file, 'utf8')) as Partial<Kept>;
      if (typeof value.device === 'string' && isObject(value.copies)) {
        const found = value as Kept;
        found.google ??= {};
        found.asked ??= {};
        return (kept = found);
      }
    } catch {
      // Nothing was kept yet.
    }
    kept = { device: randomUUID(), copies: {}, google: {}, asked: {} };
    await save(kept);
    return kept;
  }
  async function save(value: Kept): Promise<void> {
    await writeFile(file + '.tmp', JSON.stringify(value), { mode: 0o600 });
    await rename(file + '.tmp', file);
  }

  async function script(which: 'read' | 'write', input: JsonObject): Promise<JsonObject> {
    if (!runner && process.platform !== 'darwin') throw new ApiError(400, 'This works on a Mac.');
    const signal = AbortSignal.timeout(60_000);
    const args = [JSON.stringify(input)];
    let result: unknown;
    try {
      result = JSON.parse(
        await (runner
          ? runner(calendarScripts[which], args, signal)
          : runScript(calendarScripts[which], args, signal, 4 * 1024 * 1024)),
      );
    } catch {
      throw new ApiError(502, 'Could not reach Apple Calendar.');
    }
    if (isObject(result) && result.unasked)
      throw new ApiError(
        403,
        'macOS has not asked about your calendars yet. Turn the switch off and on again.',
      );
    if (isObject(result) && result.refused)
      throw new ApiError(
        403,
        'Allow Maxelle to read your calendars in System Settings, Privacy & Security, Calendars.',
      );
    if (!isObject(result) || !isObject(result.data))
      throw new ApiError(502, 'Could not reach Apple Calendar.');
    return result.data;
  }

  async function apple(ask: boolean, own: ReadonlySet<string>): Promise<ReadEvent[]> {
    const at = now();
    const data = await script('read', {
      ask,
      from: dayFrom(at, -past).toISOString(),
      to: dayFrom(at, ahead + 1).toISOString(),
    });
    const events = Array.isArray(data.events) ? data.events.filter(isObject) : [];
    const { copies } = await inTurn(async () => {
      const state = await load();
      for (const copy of Object.values(state.copies)) {
        if (copy.foreign || !copy.was || !copy.eid) continue;
        const now = events.filter((event) => String(event.eid) === copy.eid);
        if (now.length !== 1) continue;
        const [{ title: name, start, end }] = now as [JsonObject];
        const found = fieldsBetween(name, Number(start), Number(end));
        copy.theirs = signature(found) === signature(copy.was) ? undefined : found;
      }
      await save(state);
      return state;
    });
    // Copies of events Maxelle still has. A removed one that is still there shows again.
    const mine = new Set(
      Object.entries(copies)
        .filter(([id, copy]) => own.has(id) && !copy.foreign)
        .flatMap(([, copy]) => [copy.uid, copy.eid])
        .filter(Boolean),
    );
    return byDay(
      events
        .filter((event) => !mine.has(String(event.uid)) && !mine.has(String(event.eid)))
        .map((event) => ({
          // Every occurrence of a series shares the first id, so the start tells them apart.
          key: `${words(event.uid, 120) || words(event.eid, 120)}@${Number(event.start)}`,
          title: words(event.title, 200),
          calendar: words(event.calendar, 60),
          place: words(event.place, 150),
          link: words(event.link, 500),
          from: Number(event.start),
          to: Number(event.end),
          ...(event.allDay
            ? { days: [String(event.firstDay), String(event.lastDay)] as [string, string] }
            : {}),
        })),
      at,
    );
  }

  async function googleEvents(hide: ReadonlySet<string>): Promise<ReadEvent[]> {
    const at = now();
    return reading(async (client) => {
      const raw: Raw[] = [];
      let pageToken = '';
      for (let page = 0; page < 5; page++) {
        const result = await tool(client, 'list_events', {
          startTime: dayFrom(at, -past).toISOString(),
          endTime: dayFrom(at, ahead + 1).toISOString(),
          orderBy: 'startTime',
          pageSize: 100,
          ...(pageToken ? { pageToken } : {}),
        });
        const answer = googleAnswer(result);
        await inTurn(() => noteGoogle(answer.events));
        const mine = new Set([...hide, ...Object.values(kept!.google).map((copy) => copy.id)]);
        raw.push(
          ...answer.events
            .filter((event) => !mine.has(String(event.id)))
            .flatMap(googleEvent(answer.calendar)),
        );
        pageToken = answer.next;
        if (!pageToken) break;
      }
      return byDay(raw, at);
    });
  }

  async function read(body: JsonObject): Promise<object> {
    const { service, ask, own } = body;
    if (service !== 'apple-calendar' && service !== 'google-calendar')
      throw new ApiError(400, 'Choose a calendar service.');
    if (!connected(service)) throw new ApiError(404, 'This calendar is not connected.');
    const ids = new Set(Array.isArray(own) ? own.map(String) : []);
    const events =
      service === 'apple-calendar'
        ? await apple(ask === true, ids)
        : await googleEvents(names(body.hide));
    const state = await inTurn(load);
    const changed = changedOnes(service === 'apple-calendar' ? state.copies : state.google);
    return { device: deviceOf(state), events, changed };
  }

  function deviceOf({ device }: Kept) {
    const name = hostname()
      .replace(/\.(local|lan|home)$/i, '')
      .replaceAll('-', ' ')
      .trim()
      .slice(0, 80);
    return { id: device, name: name || 'Computer' };
  }

  /**
   * Makes Apple Calendar match the events given, which are all Maxelle has. With `switched` every
   * event belongs there, so one that is gone goes too. What did not work is not noted, so the next
   * round does it again.
   */
  async function write(body: JsonObject): Promise<object> {
    if (!connected('apple-calendar')) throw new ApiError(404, 'This calendar is not connected.');
    const events = ownEvents(body.events);
    const keep = names(body.keep);
    return inTurn(async () => {
      const state = await load();
      const today = dayKey(now());
      const instant = (date: string, time: string) => new Date(`${date}T${time}:00`).toISOString();
      const stored = ({ title, date, start, end }: Fields) => ({
        title,
        start: instant(date, start),
        end: instant(date, end),
      });
      const sent = new Map<string, Own>();
      const ops: JsonObject[] = [];
      const removal = (id: string, { uid, eid }: Copy) => ({ key: id, op: 'remove', uid, eid });
      for (const event of events) {
        sent.set(event.id, event);
        const copy = Object.hasOwn(state.copies, event.id) ? state.copies[event.id] : undefined;
        if (event.want === undefined) continue;
        if (!event.want) {
          if (copy?.foreign) delete state.copies[event.id];
          else if (copy) ops.push(removal(event.id, copy));
          continue;
        }
        if (copy) {
          copy.marked = event.marked;
          if (keep.has(event.id)) {
            delete copy.theirs;
            delete copy.was;
            copy.hash = '';
          }
          if (settle(copy, event)) copy.hash = hashOf(event);
          if (copy.theirs) continue;
          if (copy.hash === hashOf(event)) {
            if (!copy.foreign) copy.was = fields(event);
            continue;
          }
        }
        // The past is not copied over when the switch is first turned on.
        if (!copy && (event.other || event.date < today)) continue;
        ops.push({
          key: event.id,
          op: copy && !copy.foreign ? 'update' : 'add',
          ...stored(event),
          ...(copy && !copy.foreign
            ? { uid: copy.uid, eid: copy.eid, ...(copy.was ? { was: stored(copy.was) } : {}) }
            : {}),
        });
      }
      for (const [id, copy] of Object.entries(state.copies)) {
        if (sent.has(id) || !(body.switched === true || copy.marked)) continue;
        if (copy.foreign) delete state.copies[id];
        else ops.push(removal(id, copy));
      }
      let failed = 0;
      if (ops.length) {
        const data = await script('write', {
          ask: body.ask === true,
          ops: ops.slice(0, writesAtOnce),
        });
        const results = Array.isArray(data.results) ? data.results.filter(isObject) : [];
        for (const result of results) {
          const id = String(result.key);
          const event = sent.get(id);
          const copy = state.copies[id];
          if (result.failed) failed++;
          else if (isObject(result.changed)) {
            const { title: name, start, end } = result.changed;
            if (copy) copy.theirs = fieldsBetween(name, Number(start), Number(end));
          } else if (result.gone || !event || event.want === false) delete state.copies[id];
          else {
            const made = { hash: hashOf(event), marked: event.marked };
            state.copies[id] = result.foreign
              ? { uid: '', eid: '', ...made, foreign: true }
              : { uid: String(result.uid), eid: String(result.eid), ...made, was: fields(event) };
          }
        }
      }
      await save(state);
      if (failed) throw new ApiError(502, 'Apple Calendar did not save every event.');
      const copies = Object.entries(state.copies).flatMap(([id, { foreign, was, hash }]) =>
        foreign ? [] : [{ id, was: was ? signature(was) : hash || '?' }],
      );
      return {
        device: deviceOf(state),
        copies,
        changed: changedOnes(state.copies),
        more: ops.length > writesAtOnce,
      };
    });
  }

  /** Notes which of Maxelle's copies the person changed, from events Google just returned. */
  async function noteGoogle(events: JsonObject[]): Promise<void> {
    const state = await load();
    let changed = false;
    for (const copy of Object.values(state.google)) {
      if (copy.foreign || !copy.was) continue;
      const found = events.find((event) => event.id === copy.id);
      const at = found && googleFields(found);
      if (!at) continue;
      const theirs = signature(at) === signature(copy.was) ? undefined : at;
      changed ||= JSON.stringify(theirs) !== JSON.stringify(copy.theirs);
      copy.theirs = theirs;
    }
    if (changed) await save(state);
  }

  const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  /** Never guests, and no mail to anyone. */
  const callOf = ({ kind, event, id }: Op) =>
    kind === 'remove'
      ? { name: 'delete_event', arguments: { eventId: id, notificationLevel: 'NONE' } }
      : {
          name: kind === 'add' ? 'create_event' : 'update_event',
          arguments: {
            ...(kind === 'update' ? { eventId: id } : {}),
            summary: event!.title,
            startTime: `${event!.date}T${event!.start}:00`,
            endTime: `${event!.date}T${event!.end}:00`,
            timeZone: zone(),
            notificationLevel: 'NONE',
          },
        };

  async function reading<T>(work: (client: McpConnection) => Promise<T>): Promise<T> {
    const signal = AbortSignal.timeout(45_000);
    let source: McpSource | undefined;
    let client: McpConnection | undefined;
    try {
      const open = await google?.(signal);
      if (!open) throw new ApiError(404, 'Google Calendar is not connected.');
      ({ source, client } = open);
      return await work(open.client);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      const refused = source && refusal(error, source);
      if (refused) throw refused;
      throw new ApiError(
        502,
        (error as { code?: unknown }).code === 429
          ? 'Google Calendar asks to wait a while. Maxelle tries again later.'
          : 'Google Calendar did not answer.',
      );
    } finally {
      await client?.close().catch(() => {});
    }
  }
  const tool = (client: McpConnection, name: string, args: JsonObject) =>
    client.callTool({ name, arguments: args }, undefined, {
      signal: AbortSignal.timeout(20_000),
      timeout: 20_000,
    });

  /** The event with this id as it is in Google Calendar now, or nothing when it was removed. */
  const current = (id: string) =>
    reading(async (client) => {
      const result = await tool(client, 'get_event', { eventId: id });
      if (isObject(result) && result.isError) {
        if (/not.?found|404|410|deleted/i.test(JSON.stringify(result.content))) return undefined;
        throw new Error('refused');
      }
      const event = googleValue(result);
      return event.status === 'cancelled' ? undefined : googleFields(event);
    });

  /** A fresh look before making one, so that the same event is not made twice. */
  const already = (event: Fields) =>
    reading(async (client) => {
      const [year, month, date] = event.date.split('-').map(Number);
      const result = await tool(client, 'list_events', {
        startTime: new Date(year!, month! - 1, date!).toISOString(),
        endTime: new Date(year!, month! - 1, date! + 1).toISOString(),
        pageSize: 250,
      });
      return googleAnswer(result).events.some((other) => {
        const found = googleFields(other);
        return !!found && signature(found) === signature(event);
      });
    });

  function planGoogle(state: Kept, events: Own[], keep: ReadonlySet<string>): Op[] {
    const today = dayKey(now());
    const ops: Op[] = [];
    const sent = new Set<string>();
    for (const event of events) {
      sent.add(event.id);
      const copy = Object.hasOwn(state.google, event.id) ? state.google[event.id] : undefined;
      if (!copy) {
        if (event.want && !event.other && event.date >= today)
          ops.push({ kind: 'add', key: event.id, id: '', event: fields(event) });
        continue;
      }
      if (copy.foreign) {
        if (event.want === false) delete state.google[event.id];
        continue;
      }
      if (event.want === false) ops.push({ kind: 'remove', key: event.id, id: copy.id });
      else {
        if (keep.has(event.id)) {
          delete copy.theirs;
          delete copy.was;
        }
        settle(copy, event);
        if (!copy.theirs && (!copy.was || signature(copy.was) !== signature(event)))
          ops.push({ kind: 'update', key: event.id, id: copy.id, event: fields(event) });
      }
    }
    for (const [key, copy] of Object.entries(state.google)) {
      if (sent.has(key)) continue;
      if (copy.foreign) delete state.google[key];
      else ops.push({ kind: 'remove', key, id: copy.id });
    }
    const pending = new Set(ops.map(({ key }) => key));
    for (const key of Object.keys(state.asked)) if (!pending.has(key)) delete state.asked[key];
    return ops;
  }

  /** What came of one call: done, a question for the person, or their no. */
  function took(state: Kept, op: Op, outcome: GoogleOutcome, outcomes: Outcomes): void {
    if ('question' in outcome) {
      state.asked[op.key] = op.kind;
      questions.set(outcome.question.id, op);
      outcomes.asked.push({ id: op.key, question: outcome.question });
      return;
    }
    delete state.asked[op.key];
    if ('declined' in outcome) {
      // The copy, where there is one, stays in Google as it is and is no longer Maxelle's.
      delete state.google[op.key];
      outcomes.declined.push({ id: op.key, made: op.kind !== 'add' });
    } else if (op.kind === 'remove') delete state.google[op.key];
    else {
      const made = op.kind === 'add' ? words(googleValue(outcome.result).id, 200) : op.id;
      if (!made) throw new ApiError(502, 'Google Calendar did not say what it made.');
      state.google[op.key] = { id: made, was: op.event };
    }
  }

  function googleResult(state: Kept, outcomes: Outcomes, more: boolean) {
    return {
      device: deviceOf(state),
      copies: Object.entries(state.google).flatMap(([id, { foreign, was, id: ref }]) =>
        foreign ? [] : [{ id, was: was ? signature(was) : '?', ref }],
      ),
      changed: changedOnes(state.google),
      asks: Object.keys(state.asked),
      ...outcomes,
      more,
    };
  }

  /**
   * Makes Google Calendar match the marks. An event Google asked about waits: it runs again only
   * when the person asks to see the question, and only their choice answers it.
   */
  async function writeGoogle(body: JsonObject): Promise<object> {
    if (!connected('google-calendar')) throw new ApiError(404, 'This calendar is not connected.');
    const events = ownEvents(body.events);
    const { review, answer } = body;
    return inTurn(async () => {
      const state = await load();
      const outcomes: Outcomes = { asked: [], declined: [], removed: [] };
      const service = await acts?.();
      if (!service) throw new ApiError(404, 'Google Calendar is not connected.');
      let ops = planGoogle(state, events, names(body.keep));
      if (isObject(answer)) {
        const id = String(answer.question);
        const op = questions.get(id);
        if (!op) throw new ApiError(409, 'This question is no longer open. Nothing was done.');
        const outcome = await service.answer(id, String(answer.choice));
        questions.delete(id);
        took(state, op, outcome, outcomes);
        await save(state);
        return googleResult(state, outcomes, false);
      }
      ops = ops.filter((op) => (review ? op.key === review : !Object.hasOwn(state.asked, op.key)));
      let failure: unknown;
      for (const op of ops.slice(0, googleAtOnce)) {
        try {
          if (op.kind === 'add' && (await already(op.event!))) {
            state.google[op.key] = { id: '', was: op.event, foreign: true };
            continue;
          }
          const copy = state.google[op.key];
          if (op.kind === 'update' && copy?.was) {
            const found = await current(op.id);
            if (!found) {
              delete state.google[op.key];
              delete state.asked[op.key];
              outcomes.removed.push(op.key);
              continue;
            }
            if (signature(found) !== signature(copy.was)) {
              if (signature(found) === signature(op.event!)) copy.was = found;
              else copy.theirs = found;
              continue;
            }
          }
          took(state, op, await service.start(callOf(op)), outcomes);
        } catch (error) {
          failure = error;
          break;
        }
      }
      await save(state);
      if (failure) throw failure;
      return googleResult(state, outcomes, ops.length > googleAtOnce);
    });
  }

  return { read, write, writeGoogle };
}

function googleValue(result: unknown): JsonObject {
  const reply: JsonObject = isObject(result) ? result : {};
  if (reply.isError) throw new Error('refused');
  let value: unknown = reply.structuredContent;
  if (!isObject(value)) {
    const first: unknown = Array.isArray(reply.content) ? reply.content[0] : undefined;
    value = JSON.parse(isObject(first) && typeof first.text === 'string' ? first.text : '');
  }
  if (!isObject(value)) throw new Error('unreadable');
  return value;
}

/** A timed event of one day as Maxelle writes them. Anything else never matches one. */
function googleFields(event: JsonObject): Fields | undefined {
  const start: JsonObject = isObject(event.start) ? event.start : {};
  const end: JsonObject = isObject(event.end) ? event.end : {};
  const from = Date.parse(String(start.dateTime ?? start.date));
  const to = Date.parse(String(end.dateTime ?? end.date));
  return Number.isNaN(from) || Number.isNaN(to)
    ? undefined
    : fieldsBetween(event.summary, from, to);
}

function googleAnswer(result: unknown) {
  const value = googleValue(result);
  const summary = words(value.summary, 60);
  return {
    events: Array.isArray(value.events) ? value.events.filter(isObject) : [],
    // The main calendar is named after the address of its owner.
    calendar: !summary || summary.includes('@') ? 'Google Calendar' : summary,
    next: typeof value.nextPageToken === 'string' ? value.nextPageToken : '',
  };
}

const call =
  /https:\/\/[^\s<>"]*(?:zoom\.us|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com)\/[^\s<>"]*/;

const googleEvent =
  (calendar: string) =>
  (event: JsonObject): Raw[] => {
    const attendees = Array.isArray(event.attendees) ? event.attendees.filter(isObject) : [];
    if (
      event.status === 'cancelled' ||
      attendees.some((guest) => guest.self && guest.responseStatus === 'declined')
    )
      return [];
    const start: JsonObject = isObject(event.start) ? event.start : {};
    const end: JsonObject = isObject(event.end) ? event.end : {};
    const whole = typeof start.date === 'string' && typeof end.date === 'string';
    const from = Date.parse(whole ? `${start.date as string}T00:00:00` : String(start.dateTime));
    const to = Date.parse(whole ? `${end.date as string}T00:00:00` : String(end.dateTime));
    if (Number.isNaN(from) || Number.isNaN(to)) return [];
    const meet: JsonObject = isObject(event.conferenceData) ? event.conferenceData : {};
    const video: JsonObject = isObject(meet.videoEntryPoint) ? meet.videoEntryPoint : {};
    const link =
      words(video.uri, 500) ||
      words(event.conferenceUrl, 500) ||
      call.exec(`${String(event.location ?? '')} ${String(event.description ?? '')}`)?.[0] ||
      '';
    return [
      {
        key: `${words(event.id, 200)}@${from}`,
        title: words(event.summary, 200),
        calendar,
        place: words(event.location, 150),
        link: link.slice(0, 500),
        from,
        to,
        // Google names the day after the last one.
        ...(whole
          ? { days: [start.date as string, dayKey(new Date(to - 1))] as [string, string] }
          : {}),
      },
    ];
  };
