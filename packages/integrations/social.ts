import { createHash, randomBytes } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isObject, type IntegrationRecord, type JsonObject } from './contracts.js';
import { ApiError } from './errors.js';
import type { McpConnection } from './mcp.js';
import { openProductHunt, productHunt } from './product-hunt.js';
import { openInBrowser } from './sign-in.js';
import type { SocialAuto, SocialPost, SocialState, SocialView } from './social-types.js';
import { neverSent, webNet, type Net } from './web-api.js';
import {
  authorizeUrl,
  openX,
  postId,
  xMe,
  xRequest,
  XRefusal,
  xRevoke,
  xTokens,
  type XTokens,
  type XUser,
} from './x.js';
import { xCost, xLength, xLimits, xMentions, xPrice } from './x-text.js';

type Source = Pick<IntegrationRecord, 'id' | 'url' | 'provider'>;
interface Signed extends XTokens {
  clientId: string;
  user: XUser;
}
export interface SocialOptions {
  dir: string;
  sources(): Source[];
  read(source: Source): string | undefined;
  write(source: Source, value: string): void;
  callback(): string;
  files?: { read(id: string): Promise<object> };
  net?: Net;
  now?: () => number;
  openPage?: (url: URL) => void;
  /** How often waiting posts are looked at. */
  everyMs?: number;
}

const mark = 'x:';
const attemptMs = 10 * 60_000;
/** A scheduled post later than this waits for the person instead of going out stale. */
export const lateMs = 6 * 3_600_000;
const aheadMs = 90 * 86_400_000;

const refuse = (message: string, status = 400): never => {
  throw new ApiError(status, message);
};
const safeId = (value: unknown): string =>
  typeof value === 'string' && /^[\w-]{1,100}$/.test(value)
    ? value
    : refuse('Invalid request identifier.');
const only = (input: JsonObject, allowed: readonly string[]) => {
  if (Object.keys(input).some((key) => !allowed.includes(key)))
    refuse('The request contains unsupported fields.');
};
const hash = (value: unknown) =>
  typeof value === 'string' && value
    ? createHash('sha256').update(value).digest('hex')
    : refuse('Say which instruction this belongs to.');

function postParts(value: unknown, pictures: number): string[] {
  const list: unknown[] = Array.isArray(value) ? value : [];
  if (!list.length || list.length > xLimits.posts)
    refuse(`A thread has at most ${xLimits.posts} posts.`);
  return list.map((part, index) => {
    if (typeof part !== 'string' || (!part.trim() && (index > 0 || !pictures)))
      return refuse('A post is empty.');
    if (xLength(part) > xLimits.length) return refuse('A post is longer than X allows.');
    return part;
  });
}

function pictureList(value: unknown): { id: string; name: string }[] {
  const list: unknown[] = Array.isArray(value) ? value : [];
  if (list.length > xLimits.pictures) refuse(`X takes at most ${xLimits.pictures} pictures.`);
  return list.map((entry) =>
    isObject(entry) && typeof entry.name === 'string'
      ? { id: safeId(entry.id), name: entry.name.slice(0, 120) }
      : refuse('One of the pictures is not valid.'),
  );
}

export function createSocial({
  dir,
  sources,
  read,
  write,
  callback,
  files,
  net = webNet,
  now = Date.now,
  openPage = openInBrowser,
  everyMs = 30_000,
}: SocialOptions) {
  const path = join(dir, 'social.sqlite3');
  const db = new DatabaseSync(path);
  chmodSync(path, 0o600);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS posts(id TEXT PRIMARY KEY, source TEXT NOT NULL, account TEXT NOT NULL, username TEXT NOT NULL,
      action TEXT NOT NULL, parts TEXT NOT NULL, pictures TEXT NOT NULL, target TEXT NOT NULL, due INTEGER NOT NULL,
      scheduled INTEGER NOT NULL, state TEXT NOT NULL, sent TEXT NOT NULL, error TEXT NOT NULL, automation TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS posts_due ON posts(state, due);
    CREATE TABLE IF NOT EXISTS autos(automation TEXT PRIMARY KEY, source TEXT NOT NULL, words TEXT NOT NULL,
      perDay INTEGER NOT NULL, monthly REAL NOT NULL, paused INTEGER NOT NULL);`);

  const attempts = new Map<
    string,
    { source: Source; clientId: string; verifier: string; ends: number }
  >();
  const renewals = new Map<string, Promise<string>>();
  const running = new Map<string, Promise<void>>();

  const connected = (id: unknown): Source =>
    sources().find((source) => source.id === id && source.provider === 'x') ??
    refuse('X is not connected.', 409);

  function signed(source: Source): Signed | undefined {
    const value = read(source);
    if (!value?.startsWith(mark)) return undefined;
    return JSON.parse(value.slice(mark.length)) as Signed;
  }

  async function renew(source: Source): Promise<string> {
    const saved = signed(source) ?? refuse('Sign in to X again.', 401);
    if (saved.expires - 60_000 > now()) return saved.access;
    let tokens: XTokens;
    try {
      tokens = await xTokens(
        net,
        { grant_type: 'refresh_token', refresh_token: saved.refresh, client_id: saved.clientId },
        now(),
      );
    } catch (error) {
      if (error instanceof XRefusal) return refuse('Sign in to X again.', 401);
      throw error;
    }
    // A renewal token works once, so it is kept before anything else can fail.
    write(source, mark + JSON.stringify({ ...saved, ...tokens }));
    return tokens.access;
  }
  function accessToken(source: Source): Promise<string> {
    let work = renewals.get(source.id);
    if (!work) {
      work = renew(source).finally(() => renewals.delete(source.id));
      renewals.set(source.id, work);
    }
    return work;
  }

  const row = (id: string) => db.prepare('SELECT * FROM posts WHERE id=?').get(id);
  function decode(value: Record<string, unknown>): SocialPost {
    const parts = JSON.parse(String(value.parts)) as string[];
    const sent = JSON.parse(String(value.sent)) as string[];
    const action = String(value.action) as SocialPost['action'];
    return {
      id: String(value.id),
      source: String(value.source),
      account: String(value.username),
      action,
      parts,
      pictures: JSON.parse(String(value.pictures)) as SocialPost['pictures'],
      target: String(value.target),
      due: new Date(Number(value.due)).toISOString(),
      scheduled: !!value.scheduled,
      state: String(value.state) as SocialState,
      sent,
      url:
        action === 'delete' || !sent[0]
          ? ''
          : `https://x.com/${String(value.username)}/status/${sent[0]}`,
      error: String(value.error),
      cost: action === 'delete' ? 0.01 : xCost(parts),
      automation: String(value.automation),
      created: new Date(Number(value.created)).toISOString(),
    };
  }
  const post = (id: string) => decode(row(id)!);
  const settle = (id: string, state: SocialState, error = '') =>
    void db.prepare('UPDATE posts SET state=?, error=? WHERE id=?').run(state, error, id);

  async function upload(token: string, pictures: SocialPost['pictures']): Promise<string[]> {
    const ids: string[] = [];
    for (const { id, name } of pictures) {
      if (!files) refuse('Pictures cannot be read in this process.');
      const found = (await files!.read(id)) as { name?: string; data?: string };
      const kind = /\.(png|jpe?g|webp|gif)$/i.exec(found.name ?? '')?.[1];
      if (!kind || !found.data) refuse(`${name} is not a picture X takes.`);
      if (Buffer.byteLength(found.data!, 'base64') > xLimits.pictureBytes)
        refuse(`${name} is larger than the 5 MB X takes.`);
      const answer = await xRequest(net, token, 'POST', 'media/upload', {
        media: found.data,
        media_category: kind!.toLowerCase() === 'gif' ? 'tweet_gif' : 'tweet_image',
      });
      const media = isObject(answer.data) ? answer.data.id : undefined;
      ids.push(typeof media === 'string' ? media : refuse('X did not accept a picture.', 502));
    }
    return ids;
  }

  /** Each part is written down as it goes out, so nothing that may be on X is ever sent again. */
  async function deliver(id: string): Promise<void> {
    const claimed = db
      .prepare("UPDATE posts SET state='sending', error='' WHERE id=? AND state='waiting'")
      .run(id);
    if (!claimed.changes) return;
    const value = row(id)!;
    const item = decode(value);
    let posting = false;
    try {
      const source = connected(item.source);
      if (signed(source)?.user.id !== value.account)
        refuse(`X is now signed in to another account than @${item.account}.`, 409);
      const token = await accessToken(source);
      if (item.action === 'delete') {
        posting = true;
        await xRequest(net, token, 'DELETE', `tweets/${postId(item.target)}`);
        return settle(id, 'sent');
      }
      const sent = item.sent;
      const media = sent.length ? [] : await upload(token, item.pictures);
      for (let index = sent.length; index < item.parts.length; index++) {
        const to = index ? sent[index - 1] : item.target;
        posting = true;
        const answer = await xRequest(net, token, 'POST', 'tweets', {
          text: item.parts[index],
          ...(to ? { reply: { in_reply_to_tweet_id: to } } : {}),
          ...(!index && media.length ? { media: { media_ids: media } } : {}),
        });
        const made = isObject(answer.data) ? answer.data.id : undefined;
        if (typeof made !== 'string') throw new Error('X did not say which post it made.');
        sent.push(made);
        db.prepare('UPDATE posts SET sent=? WHERE id=?').run(JSON.stringify(sent), id);
        posting = false;
      }
      settle(id, 'sent');
    } catch (error) {
      const message = error instanceof ApiError ? error.message : 'X could not be reached.';
      const partly = post(id).sent.length;
      const thread = partly ? `${partly} of ${item.parts.length} posts went out. ` : '';
      if (neverSent(error) && item.scheduled && !partly) return settle(id, 'waiting', message);
      // Only an answer that says no, or a request that never left, is safe to repeat by hand.
      if (posting && !neverSent(error) && !(error instanceof XRefusal))
        return settle(
          id,
          'unknown',
          thread + 'The answer from X was lost. Check your profile before trying again.',
        );
      settle(id, 'failed', thread + message);
    }
  }
  function send(id: string): Promise<void> {
    let work = running.get(id);
    if (!work) {
      work = deliver(id).finally(() => running.delete(id));
      running.set(id, work);
    }
    return work;
  }

  async function tick(): Promise<void> {
    db.prepare(
      "UPDATE posts SET state='missed', error=? WHERE state='waiting' AND scheduled=1 AND due < ?",
    ).run('Maxelle was not running or had no connection at that time.', now() - lateMs);
    const due = db
      .prepare("SELECT id FROM posts WHERE state='waiting' AND due <= ? ORDER BY due LIMIT 5")
      .all(now());
    for (const { id } of due) await send(String(id));
  }

  interface Wanted {
    id: string;
    source: Source;
    user: XUser;
    action: SocialPost['action'];
    parts: string[];
    pictures: SocialPost['pictures'];
    target: string;
    due: number;
    scheduled: boolean;
    automation: string;
  }
  function insert(wanted: Wanted, state: SocialState, error = ''): void {
    db.prepare('INSERT INTO posts VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      wanted.id,
      wanted.source.id,
      wanted.user.id,
      wanted.user.username,
      wanted.action,
      JSON.stringify(wanted.parts),
      JSON.stringify(wanted.pictures),
      wanted.target,
      wanted.due,
      Number(wanted.scheduled),
      state,
      '[]',
      error,
      wanted.automation,
      now(),
    );
    db.exec(
      "DELETE FROM posts WHERE state!='waiting' AND rowid <= (SELECT rowid FROM posts ORDER BY rowid DESC LIMIT 1 OFFSET 2000)",
    );
  }
  function userOf(source: Source, account: unknown): XUser {
    const user = signed(source)?.user ?? refuse('Sign in to X again.', 401);
    if (account !== user.username)
      refuse(`This was prepared for another account. X is signed in as @${user.username}.`, 409);
    return user;
  }

  /** What a person approved on its card. The id of the card makes a second click harmless. */
  async function publish(input: JsonObject): Promise<SocialPost> {
    only(input, ['id', 'source', 'account', 'action', 'parts', 'pictures', 'target', 'when']);
    const id = safeId(input.id);
    const before = row(id);
    // In these states nothing was carried out, or only a part that is written down.
    if (before && !['failed', 'missed', 'held'].includes(String(before.state))) {
      await send(id);
      return post(id);
    }
    const source = connected(input.source);
    const user = userOf(source, input.account);
    if (before) {
      if (before.account !== user.id) refuse('This was prepared for another account.', 409);
      if (decode(before).sent.length) {
        db.prepare("UPDATE posts SET state='waiting', scheduled=0, due=? WHERE id=?").run(
          now(),
          id,
        );
        await send(id);
        return post(id);
      }
    }
    const action = (['post', 'reply', 'delete'] as const).find((entry) => entry === input.action);
    if (!action) refuse('Say what to do.');
    const pictures = pictureList(input.pictures);
    const parts = action === 'delete' ? [] : postParts(input.parts, pictures.length);
    if (action === 'reply' && parts.length !== 1) refuse('A reply is one post.');
    const target = action === 'post' ? '' : postId(input.target);
    let due = now();
    if (input.when !== undefined) {
      if (action !== 'post') refuse('Only your own new posts can be scheduled.');
      due = typeof input.when === 'string' ? Date.parse(input.when) : NaN;
      if (!Number.isFinite(due) || due < now() - 60_000 || due > now() + aheadMs)
        refuse('Pick a time within the next 90 days.');
    }
    const scheduled = input.when !== undefined;
    // Approved by a person now, so it no longer counts for the automation that prepared it.
    db.prepare('DELETE FROM posts WHERE id=?').run(id);
    insert(
      {
        id,
        source,
        user,
        action: action!,
        parts,
        pictures,
        target,
        due,
        scheduled,
        automation: '',
      },
      'waiting',
    );
    if (!scheduled || due <= now()) await send(id);
    return post(id);
  }

  const autoOf = (automation: string) =>
    db.prepare('SELECT * FROM autos WHERE automation=?').get(automation);

  function used(automation: string) {
    const today = new Date(now());
    today.setHours(0, 0, 0, 0);
    const month = new Date(today);
    month.setDate(1);
    let posts = 0;
    let spent = 0;
    for (const value of db
      .prepare('SELECT parts, sent, state, created FROM posts WHERE automation=? AND created >= ?')
      .all(automation, month.getTime())) {
      const parts = JSON.parse(String(value.parts)) as string[];
      const sent = (JSON.parse(String(value.sent)) as string[]).length;
      const state = String(value.state);
      const counted = ['waiting', 'sending', 'sent', 'unknown'].includes(state)
        ? parts
        : parts.slice(0, sent);
      spent += counted.reduce((total, part) => total + xPrice(part), 0);
      if (counted.length && Number(value.created) >= today.getTime()) posts++;
    }
    return { posts, spent: Math.round(spent * 1000) / 1000 };
  }

  /**
   * A post nobody clicked. Only the switch the person turned on for this automation allows it, and
   * everything it could not do is written to the log with the reason.
   */
  async function autoPublish(input: JsonObject): Promise<SocialPost> {
    only(input, ['id', 'automation', 'instruction', 'source', 'account', 'parts', 'outside']);
    const id = safeId(input.id);
    if (row(id)) return post(id);
    const automation = safeId(input.automation);
    const setting = autoOf(automation) ?? refuse('This automation may not post on its own.', 403);
    const source = connected(input.source);
    const user = userOf(source, input.account);
    const parts = postParts(input.parts, 0);
    const wanted: Wanted = {
      id,
      source,
      user,
      action: 'post',
      parts,
      pictures: [],
      target: '',
      due: now(),
      scheduled: false,
      automation,
    };
    const { posts, spent } = used(automation);
    const same = db
      .prepare(
        "SELECT 1 FROM posts WHERE parts=? AND created > ? AND state IN ('waiting','sending','sent','unknown')",
      )
      .get(JSON.stringify(parts), now() - 30 * 86_400_000);
    const why =
      setting.source !== source.id || setting.words !== hash(input.instruction)
        ? 'The automation changed since posting on its own was turned on.'
        : setting.paused
          ? 'Posting on its own is paused.'
          : input.outside !== false
            ? 'This run used text from somewhere else, such as a page, a mail or a post.'
            : parts.some(xMentions)
              ? 'The post mentions an account.'
              : same
                ? 'The same text was posted in the last 30 days.'
                : posts >= Number(setting.perDay)
                  ? 'The limit of posts for today is reached.'
                  : spent + xCost(parts) > Number(setting.monthly) + 1e-9
                    ? 'The spending limit of this month is reached.'
                    : '';
    insert(wanted, why ? 'held' : 'waiting', why);
    if (!why) await send(id);
    return post(id);
  }

  function setAuto(input: JsonObject): void {
    only(input, ['automation', 'instruction', 'source', 'perDay', 'monthly', 'paused', 'off']);
    const automation = safeId(input.automation);
    if (input.off === true)
      return void db.prepare('DELETE FROM autos WHERE automation=?').run(automation);
    if (typeof input.paused === 'boolean' && input.instruction === undefined) {
      db.prepare('UPDATE autos SET paused=? WHERE automation=?').run(
        Number(input.paused),
        automation,
      );
      return;
    }
    const source = connected(input.source);
    const perDay = Number(input.perDay);
    const monthly = Number(input.monthly);
    if (!Number.isInteger(perDay) || perDay < 1 || perDay > 10)
      refuse('Posts a day is a number from 1 to 10.');
    if (!(monthly >= 0.1 && monthly <= 100)) refuse('The monthly limit is from $0.10 to $100.');
    db.prepare('INSERT OR REPLACE INTO autos VALUES (?,?,?,?,?,0)').run(
      automation,
      source.id,
      hash(input.instruction),
      perDay,
      monthly,
    );
  }

  function view(): SocialView {
    const accounts = sources().flatMap((source) => {
      if (source.provider !== 'x') return [];
      const user = signed(source)?.user;
      return user ? [{ source: source.id, username: user.username, name: user.name }] : [];
    });
    const posts = db
      .prepare(
        "SELECT * FROM posts WHERE state IN ('waiting','sending') OR rowid > (SELECT coalesce(max(rowid),0) - 100 FROM posts) ORDER BY rowid DESC LIMIT 200",
      )
      .all()
      .map(decode);
    const autos: SocialAuto[] = db
      .prepare('SELECT * FROM autos')
      .all()
      .map((value) => ({
        automation: String(value.automation),
        perDay: Number(value.perDay),
        monthly: Number(value.monthly),
        paused: !!value.paused,
        spent: used(String(value.automation)).spent,
      }));
    return { callback: callback(), accounts, posts, autos };
  }

  /** The text of an own post, so that a card can show what would be removed. */
  async function look(input: JsonObject): Promise<{ id: string; text: string }> {
    only(input, ['source', 'target']);
    const source = connected(input.source);
    const id = postId(input.target);
    for (const value of db
      .prepare("SELECT parts, sent FROM posts WHERE action!='delete' AND instr(sent, ?)")
      .all(`"${id}"`)) {
      const index = (JSON.parse(String(value.sent)) as string[]).indexOf(id);
      if (index >= 0) return { id, text: (JSON.parse(String(value.parts)) as string[])[index] };
    }
    const user = signed(source)?.user ?? refuse('Sign in to X again.', 401);
    const { data } = await xRequest(
      net,
      await accessToken(source),
      'GET',
      `tweets/${id}?tweet.fields=author_id`,
    );
    if (!isObject(data) || data.author_id !== user.id || typeof data.text !== 'string')
      return refuse('Only your own posts can be deleted.', 403);
    return { id, text: data.text };
  }

  let timer: NodeJS.Timeout | undefined;
  return {
    view,
    publish,
    autoPublish,
    setAuto,
    look,
    tick,
    cancel(input: JsonObject): SocialPost {
      only(input, ['id']);
      const id = safeId(input.id);
      db.prepare("UPDATE posts SET state='cancelled' WHERE id=? AND state='waiting'").run(id);
      return row(id) ? post(id) : refuse('There is no such post.', 404);
    },
    /** Called once, by the process that owns the data folder. */
    start(): void {
      // Whatever was on its way when the last process ended may be on X already.
      db.prepare("UPDATE posts SET state='unknown', error=? WHERE state='sending'").run(
        'Maxelle stopped while sending. Check your profile before trying again.',
      );
      const look = () => void tick().catch(() => {});
      timer = setInterval(look, everyMs);
      timer.unref();
      look();
    },
    async close(): Promise<void> {
      clearInterval(timer);
      await Promise.allSettled([...running.values()]);
      db.close();
    },
    signIn(source: Source, clientId: unknown): void {
      if (typeof clientId !== 'string' || !/^[\w-]{8,200}$/.test(clientId.trim()))
        refuse('Paste the Client ID of your X app.');
      const state = randomBytes(24).toString('base64url');
      const verifier = randomBytes(48).toString('base64url');
      const id = (clientId as string).trim();
      for (const [key, attempt] of attempts)
        if (attempt.source.id === source.id || attempt.ends < now()) attempts.delete(key);
      attempts.set(state, { source, clientId: id, verifier, ends: now() + attemptMs });
      openPage(authorizeUrl(id, callback(), state, verifier));
    },
    /** False when the sign-in that came back is not one of X. */
    async finish(query: URLSearchParams): Promise<boolean> {
      const state = query.get('state') ?? '';
      const attempt = attempts.get(state);
      if (!attempt) return false;
      attempts.delete(state);
      const code = query.get('code');
      if (attempt.ends < now() || !code)
        refuse('Signing in was cancelled. Start again in Maxelle.');
      try {
        const tokens = await xTokens(
          net,
          {
            grant_type: 'authorization_code',
            code: code!,
            client_id: attempt.clientId,
            redirect_uri: callback(),
            code_verifier: attempt.verifier,
          },
          now(),
        );
        const user = await xMe(net, tokens.access);
        write(
          attempt.source,
          mark + JSON.stringify({ ...tokens, clientId: attempt.clientId, user }),
        );
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError(502, 'X did not accept this sign-in. Try again in Maxelle.');
      }
      return true;
    },
    credential: async (source: Source): Promise<string | undefined> =>
      source.provider === 'x' ? (signed(source) ? accessToken(source) : undefined) : read(source),
    connection(source: Source, token: string | undefined): McpConnection {
      if (!token) return refuse('Connect this service first.', 401);
      return source.provider === 'x'
        ? openX(net, token, () => signed(source)?.user)
        : openProductHunt(net, token);
    },
    async test(source: Source): Promise<{ ok: boolean; detail: string }> {
      // A test of X reads what was saved, because every read there costs money.
      if (source.provider === 'x') {
        const user = signed(source)?.user;
        return user
          ? { ok: true, detail: `Signed in as @${user.username}.` }
          : { ok: false, detail: 'Sign in to X.' };
      }
      const token = read(source) ?? refuse('Enter a developer token.');
      const data = await productHunt(net, token, 'query { viewer { user { username } } }');
      const user = isObject(data.viewer) ? data.viewer.user : undefined;
      return isObject(user)
        ? { ok: true, detail: `Connected as @${String(user.username)}.` }
        : { ok: false, detail: 'Product Hunt did not say whose token this is.' };
    },
    /** Ends the sign-in at X and drops what was still waiting to go out. */
    async forget(source: Source): Promise<void> {
      db.prepare("UPDATE posts SET state='cancelled' WHERE source=? AND state='waiting'").run(
        source.id,
      );
      db.prepare('DELETE FROM autos WHERE source=?').run(source.id);
      const saved = source.provider === 'x' ? signed(source) : undefined;
      if (!saved) return;
      for (const token of [saved.refresh, saved.access])
        await xRevoke(net, saved.clientId, token).catch(() => {});
    },
  };
}
export type Social = ReturnType<typeof createSocial>;
