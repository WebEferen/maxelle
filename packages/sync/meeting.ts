/** A bot that sits in a Google Meet or Zoom call and writes down what is said. Shared by the
 * service, the computer and the phone. */

export const meetingBot = {
  /** Minutes one bot may stay, whatever the balance. */
  longest: 180,
  /** Minutes of meetings a day, of one person and of everyone. */
  dayEach: 360,
  dayAll: 6000,
  startsEachDay: 12,
  /** Seconds the bot waits to be let in, and for anyone to come. */
  lobby: 600,
  /** Seconds after the last one else leaves. */
  alone: 60,
  /** Seconds after the person leaves, so a dropped connection does not end the notes. */
  gone: 60,
  /** Minutes after which a bot leaves when nobody by the person's name ever came. */
  unseen: 10,
  lines: 20_000,
  line: 2000,
  speaker: 80,
  name: 40,
  title: 120,
  /** Days the service keeps sealed lines that no computer took. */
  keptDays: 3,
} as const;

export type BotState = 'joining' | 'waiting' | 'notes' | 'ended';
/** Why a bot left or never wrote. */
export type BotEnd = 'left' | 'minutes' | 'alone' | 'person' | 'over' | 'refused' | 'failed';

export const botStateNames: Record<BotState, string> = {
  joining: 'Joining the meeting',
  waiting: 'Asking to be let in',
  notes: 'Taking notes',
  ended: 'Left the meeting',
};
export const botEndNames: Record<BotEnd, string> = {
  left: 'You asked it to leave.',
  minutes: 'Your minutes for it ran out.',
  alone: 'It did not see you in the meeting.',
  person: 'You left the meeting.',
  over: 'The meeting ended.',
  refused: 'Nobody let it in, or recording was not allowed.',
  failed: 'It could not join this meeting.',
};

export const botSays = {
  closed: 'Maxelle cannot join meetings yet.',
  plan: 'Joining meetings comes with Premium and Ultimate.',
  unknownPlan: 'Your plan could not be read. Try again.',
  minutes: 'Your minutes of calls and meetings are used up.',
  busy: 'Maxelle is already in a meeting.',
  day: 'That was a lot of meetings for one day. Maxelle joins again tomorrow.',
  full: 'Maxelle cannot join more meetings right now. Try again in a few minutes.',
  link: 'This is not the link of a Google Meet or Zoom meeting.',
  computer: 'Open Maxelle on your computer once, so it can receive the notes.',
  unreachable: 'The meeting service is not reachable. Try again.',
} as const;

/** One sentence of a transcript. Times are milliseconds since the notes started. */
export interface SpokenLine {
  at: number;
  end: number;
  speaker: string;
  text: string;
}
/** A line as it waits at the service, sealed for one computer. */
export interface SealedLine {
  seq: number;
  sealed: string;
}
export interface BotMeeting {
  id: string;
  state: BotState;
  startedAt: string;
  /** Minutes of notes so far. */
  minutes: number;
  /** The most it can use. */
  most: number;
  why?: BotEnd;
  /** The title, sealed for the computer that takes the notes. */
  about?: string;
  lines?: SealedLine[];
}

export const platformOf = (link: string): 'meet' | 'zoom' | undefined =>
  link.startsWith('https://meet.google.com/') ? 'meet' : link ? 'zoom' : undefined;

/** The address of a meeting a bot may be sent to, rebuilt from its parts, or nothing. */
export function botLink(value: unknown): string {
  if (typeof value !== 'string' || value.length > 500) return '';
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return '';
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
  if (url.hostname === 'meet.google.com')
    return /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/.test(url.pathname)
      ? `https://meet.google.com${url.pathname.replace(/\/$/, '')}`
      : '';
  if (!/^(?:[a-z0-9-]{1,40}\.)?zoom\.us$/.test(url.hostname)) return '';
  if (!/^\/(?:j\/\d{9,11}|my\/[A-Za-z0-9._-]{1,60})$/.test(url.pathname)) return '';
  const password = url.searchParams.get('pwd') ?? '';
  return `https://${url.hostname}${url.pathname}${/^[A-Za-z0-9._-]{1,128}$/.test(password) ? '?pwd=' + password : ''}`;
}

/** A name a stranger will read, or one a stranger gave: one line without control characters. */
export const plainName = (value: unknown, most: number): string =>
  typeof value === 'string'
    ? value
        .replace(/[\s\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ')
        .trim()
        .slice(0, most)
    : '';

export const botName = (person: string): string =>
  person ? `Maxelle, notes for ${person}` : 'Maxelle, notes';

/** The one message the bot posts in the chat of the meeting. */
export function botMessage(person: string, language: string): string {
  const who = person || 'a participant';
  return /^pl\b/i.test(language)
    ? `Cześć, tu Maxelle. Zapisuję tekst tego spotkania jako notatki dla: ${who}. Nie nagrywam dźwięku ani obrazu. Jeśli komuś to nie pasuje, dajcie znać lub usuńcie mnie ze spotkania.`
    : `Hi, I am Maxelle. I am writing down this meeting as notes for ${who}. No audio or video is kept. If you would rather I did not, say so or remove me from the meeting.`;
}
