import { isObject, type ActKind, type JsonObject } from './contracts.js';
import { ApiError } from './errors.js';

/** What a person approved, checked. A connector turns it into one call of its service. */
export interface Mail {
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  replyTo: string;
}
export interface Meeting {
  title: string;
  /** Local time without an offset, such as 2026-01-05T10:00:00. */
  start: string;
  end: string;
  timeZone: string;
  place: string;
  guests: string[];
  about: string;
}
export interface ActCall {
  name: string;
  arguments: JsonObject;
}
export interface Acts {
  'mail-draft'?: (mail: Mail) => ActCall;
  'mail-send'?: (mail: Mail) => ActCall;
  event?: (meeting: Meeting) => ActCall;
}

const refuse = (message: string): never => {
  throw new ApiError(400, message);
};
const address = /^[^\s@<>(),;:"[\]\\]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

function people(value: unknown): string[] {
  const list: unknown[] = Array.isArray(value) ? value : [];
  if (list.length > 20) refuse('That is more than 20 people.');
  return list.map((entry) =>
    typeof entry === 'string' && entry.length <= 254 && address.test(entry)
      ? entry
      : refuse('One of the e-mail addresses is not valid.'),
  );
}
function words(value: unknown, max: number, lines = false): string {
  if (typeof value !== 'string' || value.length > max)
    return refuse('Some of the text is not valid.');
  const text = value.replaceAll('\0', '');
  return lines ? text.trim() : text.replace(/\s+/g, ' ').trim();
}
function moment(value: unknown): string {
  const text = typeof value === 'string' ? value : '';
  const found = /^(\d{4}-\d\d-\d\dT\d\d:\d\d)(?::\d\d)?$/.exec(text)?.[1];
  const parsed = new Date(`${found}:00Z`);
  // A day that does not exist would silently become another one.
  return found && !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(found)
    ? found + ':00'
    : refuse('The date or time is not valid.');
}

function mail(input: JsonObject, sending: boolean): Mail {
  const to = people(input.to);
  if (sending && !to.length) refuse('Say who should get it.');
  const replyTo = words(input.replyTo ?? '', 200);
  if (!/^[\w.:@<>+=-]*$/.test(replyTo)) refuse('The message to answer is not valid.');
  const body = words(input.body, 20_000, true);
  if (!body) refuse('The message is empty.');
  return { to, cc: people(input.cc), subject: words(input.subject ?? '', 300), body, replyTo };
}
function meeting(input: JsonObject): Meeting {
  const [start, end] = [moment(input.start), moment(input.end)];
  if (end <= start) refuse('The event ends before it starts.');
  return {
    title: words(input.title, 200) || refuse('The event has no title.'),
    start,
    end,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    place: words(input.place ?? '', 300),
    guests: people(input.guests),
    about: words(input.about ?? '', 4000, true),
  };
}

export const actKindsOf = (acts: Acts | undefined): ActKind[] =>
  (['mail-draft', 'mail-send', 'event'] as const).filter((kind) => acts?.[kind]);

/** Only a connector's own file decides which tool runs. The caller names a kind, never a tool. */
export function actCall(acts: Acts | undefined, input: JsonObject): ActCall {
  const { kind } = input;
  const make = {
    'mail-draft': () => acts?.['mail-draft']?.(mail(input, false)),
    'mail-send': () => acts?.['mail-send']?.(mail(input, true)),
    event: () => acts?.event?.(meeting(input)),
  };
  const call =
    kind === 'mail-draft' || kind === 'mail-send' || kind === 'event' ? make[kind]() : undefined;
  if (!call) throw new ApiError(403, 'This service cannot do that.');
  return call;
}

/** The change a person approved on its card, exactly as it was shown there. */
export function changeCall({ tool, args }: JsonObject): ActCall {
  if (typeof tool !== 'string' || !tool || tool.length > 180 || !isObject(args))
    return refuse('This change is not complete.');
  if (JSON.stringify(args).length > 20_000) refuse('This change is too large.');
  return { name: tool, arguments: args };
}

const pages = ({ viewUrl, htmlLink, html_url, url, permalink }: JsonObject) =>
  [viewUrl, htmlLink, html_url, url, permalink].filter((entry) => typeof entry === 'string');
const isGoogle = (host: string) => host.endsWith('.google.com');
/** The service's own site, such as linear.app for mcp.linear.app. */
export function ownSite(url: string): (host: string) => boolean {
  const site = new URL(url).hostname.split('.').slice(-2).join('.');
  return (host) => host === site || host.endsWith('.' + site);
}

/** A page of the service itself that shows what was made. Other addresses are ignored. */
export function pageOf(result: JsonObject, own = isGoogle): string {
  const seen: unknown[] = [result.structuredContent];
  const content: unknown[] = Array.isArray(result.content) ? result.content : [];
  for (const part of content)
    if (isObject(part) && typeof part.text === 'string')
      try {
        seen.push(JSON.parse(part.text));
      } catch {
        /* Plain words hold no address. */
      }
  for (const value of seen) {
    if (!isObject(value)) continue;
    const inner = Object.values(value).find((entry) => isObject(entry) && pages(entry).length);
    for (const found of [...pages(value), ...(isObject(inner) ? pages(inner) : [])]) {
      if (typeof found !== 'string' || found.length > 1000) continue;
      const url = URL.parse(found);
      if (url?.protocol === 'https:' && own(url.hostname)) return url.href;
    }
  }
  return '';
}
