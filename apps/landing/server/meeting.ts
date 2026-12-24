/**
 * The bot of `/api/meeting`. The provider's own record decides what happened and what is charged;
 * an event only says when to look. Nothing of a meeting is kept readable here.
 */
import { closeEnvelope, validKey } from '../../../packages/sync/envelope.ts';
import {
  botLink,
  botMessage,
  botName,
  botSays,
  meetingBot,
  plainName,
  type BotEnd,
  type BotMeeting,
  type BotState,
  type SealedLine,
  type SpokenLine,
} from '../../../packages/sync/meeting.ts';
import { includedMinutes, meetingBotsOpen, type Plan } from '../../../packages/sync/plan.ts';
import { inTransaction, ServiceError, token, type Sql } from '../../../packages/sync/service.ts';
import { release, reserveMinutes, settle } from './ledger.ts';
import { signedEvent, type BotChange, type Recall } from './recall.ts';

export interface MeetingParts {
  /** Nothing when this deployment has no key of the provider. */
  recall: Recall | undefined;
  /** Where the provider posts what is said. */
  hook: string;
  secret: string;
  database: <T>(work: (sql: Sql) => Promise<T>) => Promise<T>;
  plan: (user: string) => Promise<Plan | undefined>;
  open?: boolean;
  now?: () => number;
}

const day = 86_400_000;
/** How often the provider is asked about one bot. */
const lookMs = 5000;
/** After the call, sentences may still be on their way. */
const settleMs = 30_000;
const pageLines = 200;

interface Row {
  id: string;
  user: string;
  provider: string;
  open: string;
  about: string;
  person: string;
  present: string[];
  seen: boolean;
  leftAt: number | undefined;
  state: BotState;
  why: BotEnd | undefined;
  most: number;
  minutes: number;
  started: number;
  recordingAt: number | undefined;
  checkedAt: number;
}

const time = (value: unknown): number | undefined =>
  value ? new Date(value as string | Date).getTime() : undefined;
const iso = (at: number) => new Date(at).toISOString();

async function rows(sql: Sql, where: string, values: unknown[]): Promise<Row[]> {
  const found = await sql.query(
    `select * from maxelle.meeting_bots where ${where} order by started_at`,
    values,
  );
  return found.rows.map((row) => ({
    id: String(row.id),
    user: String(row.user_id),
    provider: String(row.provider_id ?? ''),
    open: String(row.open),
    about: String(row.about ?? ''),
    person: String(row.person ?? ''),
    present: (row.present ?? []) as string[],
    seen: row.seen === true,
    leftAt: time(row.left_at),
    state: row.state as BotState,
    why: (row.why ?? undefined) as BotEnd | undefined,
    most: Number(row.most),
    minutes: Number(row.minutes),
    started: time(row.started_at)!,
    recordingAt: time(row.recording_at),
    checkedAt: time(row.checked_at) ?? 0,
  }));
}

const minutesFrom = (row: Row, from: number | undefined, to: number) =>
  from === undefined ? 0 : Math.min(row.most, Math.max(1, Math.ceil((to - from) / 60_000)));

async function finish(
  parts: MeetingParts,
  row: Row,
  { at, recordingAt, why }: { at: number; recordingAt: number | undefined; why: BotEnd },
  now: number,
): Promise<void> {
  const minutes = minutesFrom(row, recordingAt, at);
  await parts.database(async (sql) => {
    await settle(sql, row.id, { amount: minutes, cost: 0 }, now);
    await sql.query(
      `update maxelle.meeting_bots set state = 'ended', why = $2, minutes = $3, ended_at = $4,
         person = null, present = '[]' where id = $1 and state <> 'ended'`,
      [row.id, why, minutes, iso(now)],
    );
  });
  // It keeps no media, so this only makes sure.
  await parts.recall?.forget(row.provider).catch(() => {});
}

/** Takes the bot out. The row ends when the provider says it has left. */
async function ask(parts: MeetingParts, row: Row, why: BotEnd): Promise<void> {
  await parts.database((sql) =>
    sql.query('update maxelle.meeting_bots set why = coalesce(why, $2) where id = $1', [
      row.id,
      why,
    ]),
  );
  await parts.recall!.leave(row.provider);
}

/** Reads what the provider knows of a bot and acts on it. */
async function tend(
  parts: MeetingParts,
  row: Row,
  now: number,
  { soon = false, act = true } = {},
): Promise<void> {
  if (row.state === 'ended' || !parts.recall || !row.provider) return;
  if (!soon && now - row.checkedAt < lookMs) return;
  const changes: BotChange[] | undefined = await parts.recall
    .read(row.provider)
    .catch(() => undefined);
  if (!changes) {
    // A provider that lost the bot cannot say what it used, so nothing is charged.
    if (now - row.started > row.most * 60_000 + day)
      await finish(parts, row, { at: now, recordingAt: undefined, why: 'failed' }, now);
    return;
  }
  const first = (code: string) => changes.find((change) => change.code === code)?.at;
  const recordingAt = first('in_call_recording');
  const left = first('call_ended');
  const gone = first('done') ?? first('fatal');
  if (gone !== undefined || (left !== undefined && now - left >= settleMs)) {
    const why =
      row.why ??
      (recordingAt === undefined
        ? first('fatal') !== undefined
          ? 'failed'
          : 'refused'
        : minutesFrom(row, recordingAt, left ?? gone!) >= row.most
          ? 'minutes'
          : 'over');
    return finish(parts, row, { at: left ?? gone!, recordingAt, why }, now);
  }
  const state: BotState =
    recordingAt !== undefined
      ? 'notes'
      : changes.at(-1)?.code === 'in_waiting_room'
        ? 'waiting'
        : 'joining';
  await parts.database((sql) =>
    sql.query(
      `update maxelle.meeting_bots set state = $2, recording_at = $3, minutes = $4, checked_at = $5
       where id = $1 and state <> 'ended'`,
      [
        row.id,
        state,
        recordingAt === undefined ? null : iso(recordingAt),
        minutesFrom(row, recordingAt, left ?? now),
        iso(now),
      ],
    ),
  );
  if (left !== undefined) return;
  const why: BotEnd | undefined =
    row.why ??
    (row.leftAt !== undefined && now - row.leftAt >= meetingBot.gone * 1000
      ? 'person'
      : row.person &&
          recordingAt !== undefined &&
          !row.seen &&
          now - recordingAt >= meetingBot.unseen * 60_000
        ? 'alone'
        : recordingAt !== undefined && now - recordingAt >= row.most * 60_000
          ? 'minutes'
          : recordingAt === undefined && now - row.started >= (2 * meetingBot.lobby + 120) * 1000
            ? 'failed'
            : undefined);
  if (!why || !act) return;
  const asked = await ask(parts, row, why).then(
    () => true,
    () => false,
  );
  if (asked) await tend(parts, { ...row, why }, now, { soon: true, act: false });
}

async function tendAll(parts: MeetingParts, user: string, now: number): Promise<void> {
  for (const row of await parts.database((sql) => rows(sql, 'user_id = $1', [user])))
    await tend(parts, row, now);
}

const computerKey = async (value: unknown): Promise<string> =>
  typeof value === 'string' && value.length <= 100 && (await validKey(value)) ? value : '';

async function answer(
  parts: MeetingParts,
  user: string,
  open: string,
): Promise<{ meetings: BotMeeting[] }> {
  return parts.database(async (sql) => {
    const meetings: BotMeeting[] = [];
    for (const row of await rows(sql, 'user_id = $1', [user])) {
      let lines: SealedLine[] | undefined;
      if (open && row.open === open) {
        const found = await sql.query(
          'select seq, sealed from maxelle.meeting_lines where bot = $1 order by seq limit $2',
          [row.id, pageLines],
        );
        lines = found.rows.map((line) => ({ seq: Number(line.seq), sealed: String(line.sealed) }));
      }
      meetings.push({
        id: row.id,
        state: row.state,
        startedAt: iso(row.started),
        minutes: row.minutes,
        most: row.most,
        ...(row.state === 'ended' && row.why ? { why: row.why } : {}),
        ...(lines ? { about: row.about, lines } : {}),
      });
    }
    return { meetings };
  });
}

/** The computer that holds the key confirms what it has. A row goes once it has everything. */
async function taken(sql: Sql, user: string, open: string, got: unknown): Promise<void> {
  if (!Array.isArray(got)) return;
  for (const entry of got.slice(0, 20)) {
    const { id, seq, done } = (entry ?? {}) as { id?: unknown; seq?: unknown; done?: unknown };
    if (typeof id !== 'string' || !Number.isSafeInteger(seq)) continue;
    const [row] = await rows(sql, 'id = $1 and user_id = $2 and open = $3', [id, user, open]);
    if (!row) continue;
    await sql.query('delete from maxelle.meeting_lines where bot = $1 and seq <= $2', [id, seq]);
    if (done === true && row.state === 'ended')
      await sql.query(
        `delete from maxelle.meeting_bots where id = $1
         and not exists (select 1 from maxelle.meeting_lines where bot = $1)`,
        [id],
      );
  }
}

async function start(
  parts: MeetingParts,
  user: string,
  input: Record<string, unknown>,
  given: string,
  now: number,
): Promise<void> {
  if (!(parts.open ?? meetingBotsOpen) || !parts.recall || !parts.secret)
    throw new ServiceError(403, botSays.closed);
  const plan = await parts.plan(user);
  if (!plan) throw new ServiceError(503, botSays.unknownPlan);
  if (!includedMinutes[plan]) throw new ServiceError(402, botSays.plan);
  const link = botLink(input.link);
  if (!link) throw new ServiceError(400, botSays.link);
  const person = plainName(input.name, meetingBot.name);
  const title = plainName(input.title, meetingBot.title) || 'Meeting';
  const language = /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/.test(String(input.language))
    ? String(input.language)
    : 'en';
  await tendAll(parts, user, now);
  const { open, held } = await parts.database(async (sql) => {
    const open =
      given ||
      String(
        (
          await sql.query(
            'select open from maxelle.meeting_keys where user_id = $1 order by at desc limit 1',
            [user],
          )
        ).rows[0]?.open ?? '',
      );
    if (!open) throw new ServiceError(409, botSays.computer);
    const today = async (mine: boolean) => {
      const { rows: found } = await sql.query(
        `select count(*) as starts, coalesce(sum(coalesce(charged, held)), 0) as minutes
         from maxelle.usage where model = 'meeting' and started_at >= $1
         ${mine ? 'and user_id = $2' : ''}`,
        mine ? [iso(now - (now % day)), user] : [iso(now - (now % day))],
      );
      return { starts: Number(found[0]!.starts), minutes: Number(found[0]!.minutes) };
    };
    const own = await today(true);
    if (own.starts >= meetingBot.startsEachDay || own.minutes >= meetingBot.dayEach)
      throw new ServiceError(429, botSays.day);
    const most = Math.min(
      meetingBot.longest,
      meetingBot.dayEach - own.minutes,
      meetingBot.dayAll - (await today(false)).minutes,
    );
    if (most < 1) throw new ServiceError(503, botSays.full);
    // All it may use is held, because the provider's own limit is fixed when the bot is made.
    const held = await reserveMinutes(sql, {
      user,
      plan,
      minutes: most,
      now,
      ms: 7 * day,
      model: 'meeting',
      limits: { atOnce: 1, perMinute: 3, dayEach: 1e9, dayAll: 1e9 },
    });
    if ('refused' in held)
      throw held.refused === 'balance'
        ? new ServiceError(402, botSays.minutes)
        : new ServiceError(409, botSays.busy);
    return { open, held };
  });
  const forget = () =>
    parts.database(async (sql) => {
      await release(sql, held.id, now);
      await sql.query('delete from maxelle.meeting_bots where id = $1', [held.id]);
    });
  let provider = '';
  try {
    const about = await closeEnvelope(open, held.id, { title });
    await parts.database((sql) =>
      sql.query(
        `insert into maxelle.meeting_bots (id, user_id, open, about, person, most, started_at)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [held.id, user, open, about, firstName(person), held.held, iso(now)],
      ),
    );
    provider = await parts.recall.create({
      link,
      name: botName(person),
      message: botMessage(person, language),
      language,
      seconds: held.held * 60,
      hook: parts.hook,
    });
    await parts.database((sql) =>
      sql.query('update maxelle.meeting_bots set provider_id = $2 where id = $1', [
        held.id,
        provider,
      ]),
    );
  } catch (error) {
    // Nobody could take out a bot we do not know of.
    if (provider) await parts.recall.leave(provider).catch(() => {});
    await forget();
    throw error;
  }
}

export async function meeting(parts: MeetingParts, user: string, input: unknown) {
  const body = (typeof input === 'object' && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  const now = (parts.now ?? Date.now)();
  const open = await computerKey(body.open);
  if (body.do === 'start') await start(parts, user, body, open, now);
  else if (body.do === 'leave') {
    const [row] = await parts.database((sql) =>
      rows(sql, 'id = $1 and user_id = $2', [String(body.id), user]),
    );
    if (row && row.state !== 'ended' && parts.recall) {
      await ask(parts, row, 'left');
      await tend(parts, { ...row, why: row.why ?? 'left' }, now, { soon: true, act: false });
    }
  } else if (body.do === 'state') {
    const device = open ? token(body.device) : '';
    await parts.database(async (sql) => {
      if (open)
        await sql.query(
          `insert into maxelle.meeting_keys (user_id, device, open, at) values ($1, $2, $3, $4)
           on conflict (user_id, device) do update set open = excluded.open, at = excluded.at`,
          [user, device, open, iso(now)],
        );
      await taken(sql, user, open, body.got);
      await sql.query('delete from maxelle.meeting_bots where ended_at < $1', [
        iso(now - meetingBot.keptDays * day),
      ]);
    });
    await tendAll(parts, user, now);
  } else throw new ServiceError(400, 'This request is not valid.');
  return answer(parts, user, open);
}

/** Before an account goes: no bot of it stays in a meeting. */
export async function eraseMeetings(parts: MeetingParts, user: string): Promise<void> {
  // A deployment without the provider may not have the tables either.
  if (!parts.recall) return;
  const now = (parts.now ?? Date.now)();
  for (const row of await parts.database((sql) => rows(sql, 'user_id = $1', [user]))) {
    if (row.state === 'ended' || !row.provider) continue;
    await parts.recall.leave(row.provider);
    await finish(parts, row, { at: now, recordingAt: row.recordingAt, why: 'left' }, now);
  }
}

const folded = (text: string): string[] =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
const firstName = (name: string): string => folded(name)[0] ?? '';

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const relative = (value: unknown): number => {
  const seconds = Number(record(value).relative);
  return Number.isFinite(seconds) && seconds >= 0 && seconds < 1e6 ? Math.round(seconds * 1000) : 0;
};

/** One sentence as the provider sends it, cut to size. */
function spoken(data: Record<string, unknown>): SpokenLine | undefined {
  const words = Array.isArray(data.words) ? data.words.slice(0, 1000).map(record) : [];
  const text = plainName(words.map((word) => String(word.text ?? '')).join(' '), meetingBot.line);
  if (!text) return undefined;
  return {
    at: relative(words[0]!.start_timestamp),
    end: relative(words.at(-1)!.end_timestamp ?? words.at(-1)!.start_timestamp),
    speaker: plainName(record(data.participant).name, meetingBot.speaker) || 'Someone',
    text,
  };
}

/** `/api/meeting-hook`. Only a signed and recent event counts, and each one once. */
export async function meetingHook(
  parts: MeetingParts,
  headers: Headers,
  body: string,
): Promise<{ accepted: true }> {
  const now = (parts.now ?? Date.now)();
  if (body.length > 256_000) throw new ServiceError(413, 'This event is too large.');
  const id = parts.secret ? signedEvent(parts.secret, headers, body, now) : undefined;
  if (!id) throw new ServiceError(401, 'This event is not signed.');
  let parsed: Record<string, unknown>;
  try {
    parsed = record(JSON.parse(body));
  } catch {
    throw new ServiceError(400, 'This request is not valid.');
  }
  const event = String(parsed.event);
  const data = record(parsed.data);
  const provider = String(record(data.bot).id ?? '');
  const row = await parts.database(async (sql) => {
    const [found] = await rows(sql, 'provider_id = $1', [provider]);
    if (!found) return undefined;
    return inTransaction(sql, async () => {
      const fresh = await sql.query(
        `insert into maxelle.meeting_events (id, bot) values ($1, $2)
         on conflict (id) do nothing returning id`,
        [id, found.id],
      );
      if (!fresh.rows.length) return undefined;
      const inner = record(data.data);
      if (event === 'transcript.data') {
        const line = spoken(inner);
        const { rows: count } = await sql.query(
          'select count(*) as n from maxelle.meeting_events where bot = $1',
          [found.id],
        );
        if (line && Number(count[0]!.n) <= meetingBot.lines)
          await sql.query('insert into maxelle.meeting_lines (bot, sealed) values ($1, $2)', [
            found.id,
            await closeEnvelope(found.open, found.id, line),
          ]);
      }
      if (event === 'participant_events.join' || event === 'participant_events.leave') {
        const who = record(inner.participant);
        const names = folded(String(who.name ?? '').slice(0, 200));
        // Our own bot carries the person's name too.
        if (found.person && names[0] !== 'maxelle' && names.includes(found.person)) {
          const others = found.present.filter((entry) => entry !== String(who.id));
          const present = event.endsWith('join') ? [...others, String(who.id)] : others;
          await sql.query(
            `update maxelle.meeting_bots set present = $2, seen = true, left_at = $3 where id = $1`,
            [found.id, JSON.stringify(present.slice(-20)), present.length ? null : iso(now)],
          );
        }
      }
      return found;
    });
  });
  // With no app open, events are what moves a meeting on.
  if (row) await tend(parts, row, now, { soon: event.startsWith('bot.') });
  return { accepted: true };
}
