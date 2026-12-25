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
}
interface Copy {
  uid: string;
  eid: string;
  hash: string;
  /** The same event was there already, so it is not ours to change or remove. */
  foreign?: true;
}
interface Own {
  id: string;
  title: string;
  date: string;
  start: string;
  end: string;
}

const writesAtOnce = 50;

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
}

export function createCalendarSync({
  dir,
  runner,
  now = () => new Date(),
  google,
  connected,
}: CalendarSyncOptions) {
  const file = join(dir, 'calendar.json');
  let kept: Kept | undefined;
  let turn: Promise<unknown> = Promise.resolve();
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
      if (typeof value.device === 'string' && isObject(value.copies)) return (kept = value as Kept);
    } catch {
      // Nothing was kept yet.
    }
    kept = { device: randomUUID(), copies: {} };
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
    const { copies } = await load();
    // Copies of events Maxelle still has. A removed one that is still there shows again.
    const mine = new Set(
      Object.entries(copies)
        .filter(([id, copy]) => own.has(id) && !copy.foreign)
        .flatMap(([, copy]) => [copy.uid, copy.eid])
        .filter(Boolean),
    );
    const events = Array.isArray(data.events) ? data.events.filter(isObject) : [];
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

  async function googleEvents(): Promise<ReadEvent[]> {
    const signal = AbortSignal.timeout(45_000);
    const at = now();
    let source: McpSource | undefined;
    let client: McpConnection | undefined;
    try {
      const open = await google?.(signal);
      if (!open) throw new ApiError(404, 'Google Calendar is not connected.');
      ({ source, client } = open);
      const raw: Raw[] = [];
      let pageToken = '';
      for (let page = 0; page < 5; page++) {
        // Only this tool, which reads.
        const result = await client.callTool(
          {
            name: 'list_events',
            arguments: {
              startTime: dayFrom(at, -past).toISOString(),
              endTime: dayFrom(at, ahead + 1).toISOString(),
              orderBy: 'startTime',
              pageSize: 100,
              ...(pageToken ? { pageToken } : {}),
            },
          },
          undefined,
          { signal, timeout: 20_000 },
        );
        const answer = googleAnswer(result);
        raw.push(...answer.events.flatMap(googleEvent(answer.calendar)));
        pageToken = answer.next;
        if (!pageToken) break;
      }
      return byDay(raw, at);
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

  async function read(body: JsonObject): Promise<object> {
    const { service, ask, own } = body;
    if (service !== 'apple-calendar' && service !== 'google-calendar')
      throw new ApiError(400, 'Choose a calendar service.');
    if (!connected(service)) throw new ApiError(404, 'This calendar is not connected.');
    const ids = new Set(Array.isArray(own) ? own.map(String) : []);
    const events =
      service === 'apple-calendar' ? await apple(ask === true, ids) : await googleEvents();
    const { device } = await inTurn(load);
    const name = hostname()
      .replace(/\.(local|lan|home)$/i, '')
      .replaceAll('-', ' ')
      .trim()
      .slice(0, 80);
    return { device: { id: device, name: name || 'Computer' }, events };
  }

  /**
   * Makes Apple Calendar match the events given, which are all Maxelle has. What did not work is not
   * noted, so the next round does it again.
   */
  async function write(body: JsonObject): Promise<object> {
    if (!connected('apple-calendar')) throw new ApiError(404, 'This calendar is not connected.');
    if (!Array.isArray(body.events)) throw new ApiError(400, 'Expected the events.');
    const events = body.events.map((value): Own => {
      const v: JsonObject = isObject(value) ? value : {};
      const [id, date, start, end] = [v.id, v.date, v.start, v.end].map((part) => words(part, 200));
      if (
        !id ||
        !/^\d{4}-\d\d-\d\d$/.test(date!) ||
        ![start, end].every((part) => /^\d\d:\d\d$/.test(part!))
      )
        throw new ApiError(400, 'One of the events is not valid.');
      return {
        id,
        title: words(v.title, 200) || 'No title',
        date: date!,
        start: start!,
        end: end!,
      };
    });
    return inTurn(async () => {
      const state = await load();
      const today = dayKey(now());
      const instant = (date: string, time: string) => new Date(`${date}T${time}:00`).toISOString();
      const hashes = new Map<string, string>();
      const ops: JsonObject[] = [];
      for (const event of events) {
        const hash = createHash('sha256')
          .update(JSON.stringify([event.title, event.date, event.start, event.end]))
          .digest('hex')
          .slice(0, 24);
        hashes.set(event.id, hash);
        const copy = Object.hasOwn(state.copies, event.id) ? state.copies[event.id] : undefined;
        if (copy?.hash === hash) continue;
        // The past is not copied over when the switch is first turned on.
        if (!copy && event.date < today) continue;
        ops.push({
          key: event.id,
          op: copy && !copy.foreign ? 'update' : 'add',
          title: event.title,
          start: instant(event.date, event.start),
          end: instant(event.date, event.end),
          ...(copy && !copy.foreign ? { uid: copy.uid, eid: copy.eid } : {}),
        });
      }
      for (const [id, copy] of Object.entries(state.copies)) {
        if (hashes.has(id)) continue;
        if (copy.foreign) delete state.copies[id];
        else ops.push({ key: id, op: 'remove', uid: copy.uid, eid: copy.eid });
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
          const hash = hashes.get(id);
          if (result.failed) failed++;
          else if (result.gone) delete state.copies[id];
          else if (!hash) delete state.copies[id];
          else if (result.foreign) state.copies[id] = { uid: '', eid: '', hash, foreign: true };
          else state.copies[id] = { uid: String(result.uid), eid: String(result.eid), hash };
        }
        await save(state);
      }
      if (failed) throw new ApiError(502, 'Apple Calendar did not save every event.');
      return { more: ops.length > writesAtOnce };
    });
  }

  return { read, write };
}

function googleAnswer(result: unknown) {
  const reply: JsonObject = isObject(result) ? result : {};
  if (reply.isError) throw new Error('refused');
  let value: unknown = reply.structuredContent;
  if (!isObject(value)) {
    const first: unknown = Array.isArray(reply.content) ? reply.content[0] : undefined;
    value = JSON.parse(isObject(first) && typeof first.text === 'string' ? first.text : '');
  }
  if (!isObject(value)) throw new Error('unreadable');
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
