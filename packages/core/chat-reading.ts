import { defused } from './knowledge.js';
import { authorOf, filtered, kindsOf, tiesFrom, type MessageFilter } from './message-links.js';
import {
  divide,
  neighbours,
  passage,
  searchMessages,
  topicsOf,
  type Found,
} from './message-search.js';
import type { Message, Room, Workspace } from './types.js';

/** Messages offered under one id of an outline. Topics or decisions can later hang off these. */
export type Stretches = Map<string, { roomId: string; messageIds: string[] }>;

/** A long message is cut to this in the list of newest messages. */
const newestCut = 1200;
const askLimit = 8000;
const searchLimit = 6000;

/** The id a line starts with, such as c1#812: the chat of this answer and the message in it. */
type Refs = (message: Message) => string;
function refsOf(room: Room, prefix: string): Refs {
  const places = new Map(room.messages.map((message, index) => [message, index + 1]));
  return (message) => `${prefix}#${places.get(message)}`;
}

function lineOf(
  state: Workspace,
  message: Message,
  found: Found,
  size: number,
  ref?: Refs,
): string {
  const author = message.role === 'user' ? 'User' : authorOf(state, message);
  const id = ref ? `[${ref(message)}] ` : '';
  return `${id}${message.createdAt.slice(0, 10)} ${author}: ${passage(message.text, found, size)}`;
}

/** Takes lines while they fit, and gives them back in the order of the chat. */
function lines(
  state: Workspace,
  messages: readonly Message[],
  found: Found,
  limit: number,
  ref?: Refs,
) {
  const taken = new Map<number, string>();
  let left = limit;
  return {
    taken,
    add(index: number, size: number): boolean {
      if (taken.has(index)) return true;
      const line = lineOf(state, messages[index]!, found, size, ref);
      if (line.length >= left) return false;
      left -= line.length + 1;
      taken.set(index, line);
      return true;
    },
    text: (wanted: (index: number) => boolean = () => true) =>
      [...taken]
        .filter(([index]) => wanted(index))
        .sort(([a], [b]) => a - b)
        .map(([, line]) => line)
        .join('\n'),
  };
}

function outline(
  messages: readonly Message[],
  roomId: string,
  prefix: string,
  range: { from: number; to: number },
  limit: number,
  offered: Stretches,
): string {
  const stretches = divide(
    messages,
    range.from,
    range.to,
    Math.max(2, Math.min(24, Math.floor(limit / 180))),
  );
  const topics = topicsOf(messages, stretches);
  let left = limit;
  return stretches
    .flatMap(({ from, to }, index) => {
      const first = messages[from]!.createdAt.slice(0, 10);
      const last = messages[to - 1]!.createdAt.slice(0, 10);
      let said = '';
      for (let at = from; at < to && !said; at++)
        if (messages[at]!.role === 'user') said = messages[at]!.text.replace(/\s+/g, ' ').trim();
      const id = `${prefix}.${index + 1}`;
      let decided = '';
      for (let at = to - 1; at >= from && !decided; at--)
        if (kindsOf(messages[at]!).has('decision'))
          decided = messages[at]!.text.replace(/\s+/g, ' ').trim();
      const line = [
        `${id} ${first}${first === last ? '' : ' to ' + last}, ${to - from} messages`,
        topics[index]!.length ? 'about ' + topics[index]!.join(' ') : '',
        said ? 'starts ' + JSON.stringify(said.slice(0, 50)) : '',
        decided ? 'decided ' + JSON.stringify(decided.slice(0, 80)) : '',
      ]
        .filter(Boolean)
        .join(', ');
      if (line.length >= left) return [];
      left -= line.length + 1;
      offered.set(id, { roomId, messageIds: messages.slice(from, to).map((entry) => entry.id) });
      return [line];
    })
    .join('\n');
}

export interface ChatParts {
  /** The whole chat, when it fits. */
  messages?: string;
  found?: string;
  newest?: string;
  outline?: string;
}

/** What of one chat goes with a request: all of it, or what the question asks for and the newest. */
export function readChat(
  state: Workspace,
  room: Room,
  query: string,
  limit: number,
  offered?: { stretches: Stretches; prefix: string },
): { parts: ChatParts; cut: boolean; best?: string; shown: string[] } {
  const { messages } = room;
  const found = searchMessages(messages, query);
  const best = messages[found.hits[0]?.index ?? -1]?.id;
  const ref = offered && refsOf(room, offered.prefix);
  const whole = lines(state, messages, found, limit, ref);
  if (messages.every((_, index) => whole.add(index, Infinity)))
    return {
      parts: { messages: whole.text() },
      cut: false,
      ...(best ? { best } : {}),
      shown: messages.map((message) => message.id),
    };
  const list = offered
    ? outline(
        messages,
        room.id,
        offered.prefix,
        { from: 0, to: messages.length },
        Math.min(2400, Math.floor(limit * 0.2)),
        offered.stretches,
      )
    : '';
  const body = limit - list.length;
  const taken = lines(state, messages, found, body, ref);
  let used = 0;
  let newest = messages.length - 1;
  // Some of the newest first, so a broad question does not push out where the chat stands.
  for (; newest >= 0 && used < body * 0.3; newest--) {
    if (!taken.add(newest, newestCut)) break;
    used += taken.taken.get(newest)!.length;
  }
  const recent = new Set(taken.taken.keys());
  for (const { index } of found.hits.slice(0, 40))
    for (const near of neighbours(messages, index)) taken.add(near, near === index ? 900 : 500);
  const hits = new Set([...taken.taken.keys()].filter((index) => !recent.has(index)));
  for (; newest >= 0; newest--) if (!taken.add(newest, newestCut)) break;
  const passages = taken.text((index) => hits.has(index));
  return {
    parts: {
      ...(passages ? { found: passages } : {}),
      newest: taken.text((index) => !hits.has(index)),
      ...(list ? { outline: list } : {}),
    },
    cut: true,
    ...(best ? { best } : {}),
    shown: [...taken.taken.keys()].map((index) => messages[index]!.id),
  };
}

export interface ChatReading {
  stretches: Stretches;
  /** Characters of chat text the first request holds. */
  used: number;
  shown: Set<string>;
  chats: { roomId: string; title: string; prefix: string }[];
  read: { chats: { roomId: string; title: string; messageId?: string }[] };
  question: string;
}

/** The further asks of one answer. Only chats the person still may give are read, each time anew. */
export function chatSource({
  state,
  rooms,
  reading,
}: {
  state: () => Workspace;
  /** The named chats that may be read now. */
  rooms: () => readonly Room[];
  reading: ChatReading;
}) {
  const given: { roomId: string; text: string }[] = [];
  const shown = new Set(reading.shown);
  const allowed = () =>
    new Map(
      reading.chats.flatMap((chat) => {
        const room = rooms().find((entry) => entry.id === chat.roomId);
        return room ? [[chat.roomId, { ...chat, room }] as const] : [];
      }),
    );
  const point = (roomId: string, messageId: string | undefined) => {
    const entry = reading.read.chats.find((chat) => chat.roomId === roomId);
    if (entry && messageId) entry.messageId ??= messageId;
  };

  return {
    used: reading.used,
    /** False when every named chat is there as a whole, or none may be read any more. */
    get more(): boolean {
      return reading.stretches.size > 0 && allowed().size > 0;
    },
    has: (id: string) =>
      reading.stretches.has(id) || reading.chats.some((chat) => id.startsWith(chat.prefix + '#')),
    /** The ids of the messages the model was given. Only these can be named as sources. */
    shown: shown as ReadonlySet<string>,

    /** Opens stretches and searches. Returns how many characters it added. */
    take(
      ids: readonly string[],
      search: string,
      left: number,
      notes: string[],
      filter: MessageFilter = {},
    ): number {
      const now = allowed();
      let spent = 0;
      const give = (roomId: string, label: string, text: string) => {
        given.push({ roomId, text: `${label}\n${text}` });
        spent += text.length;
      };
      /** A message with the ones around it, and what it is tied to. */
      const around = (id: string) => {
        const [prefix = '', number = ''] = id.split('#');
        const chat = [...now.values()].find((entry) => entry.prefix === prefix);
        const at = Number(number) - 1;
        const message = chat?.room.messages[at];
        if (!chat || !message)
          return void notes.push(`${defused(JSON.stringify(id))} is not available.`);
        const room = Math.min(askLimit, left - spent);
        if (room < 500) return void notes.push(`Not given, too much text for one answer: ${id}.`);
        const { messages } = chat.room;
        const ties = tiesFrom(state(), chat.room, at);
        const found = searchMessages([], '');
        const ref = refsOf(chat.room, prefix);
        const taken = lines(state(), messages, found, room - 800, ref);
        taken.add(at, 3000);
        for (let step = 1; step <= 4; step++)
          for (const index of [at - step, at + step]) if (messages[index]) taken.add(index, 700);
        for (const { index } of ties) if (index !== undefined) taken.add(index, 300);
        const tied = ties
          .flatMap(({ tie, index, title }) =>
            index === undefined
              ? [`${tie} ${JSON.stringify(title)}`]
              : taken.taken.has(index)
                ? [`${tie} ${ref(messages[index]!)}`]
                : [],
          )
          .join(', ');
        for (const index of taken.taken.keys()) shown.add(messages[index]!.id);
        point(chat.roomId, message.id);
        give(
          chat.roomId,
          `${chat.title}, around ${id}${tied ? '. Tied to it: ' + tied : ''}`,
          taken.text(),
        );
      };
      for (const id of ids) {
        if (id.includes('#')) {
          around(id);
          continue;
        }
        const stretch = reading.stretches.get(id);
        const chat = stretch && now.get(stretch.roomId);
        if (!stretch || !chat) {
          notes.push(`${defused(JSON.stringify(id))} is not available.`);
          continue;
        }
        const room = Math.min(askLimit, left - spent);
        if (room < 500) {
          notes.push(`Not given, too much text for one answer: ${id}.`);
          continue;
        }
        const wanted = new Set(stretch.messageIds);
        const messages = chat.room.messages.filter((message) => wanted.has(message.id));
        const found = searchMessages(messages, search || reading.question);
        const ref = refsOf(chat.room, chat.prefix);
        const whole = lines(state(), messages, found, room, ref);
        const label = `${chat.title}, stretch ${id}`;
        if (messages.every((_, index) => whole.add(index, Infinity))) {
          give(stretch.roomId, label, whole.text());
          for (const message of messages) shown.add(message.id);
          continue;
        }
        // Too long for one go: smaller stretches, and the passages that match.
        const list = outline(
          messages,
          stretch.roomId,
          id,
          { from: 0, to: messages.length },
          Math.floor(room * 0.3),
          reading.stretches,
        );
        const taken = lines(state(), messages, found, room - list.length, ref);
        for (const { index } of found.hits.slice(0, 40))
          for (const near of neighbours(messages, index)) taken.add(near, 900);
        for (let index = 0; index < messages.length; index++)
          if (!taken.add(index, newestCut)) break;
        for (const index of taken.taken.keys()) shown.add(messages[index]!.id);
        point(stretch.roomId, messages[found.hits[0]?.index ?? -1]?.id);
        give(stretch.roomId, label + ', only parts', `${list}\n${taken.text()}`);
      }
      const narrowed = !!(filter.who || filter.from || filter.to || filter.kind);
      if (search || narrowed) {
        const room = Math.min(searchLimit, left - spent);
        let any = false;
        const share = Math.floor(room / (now.size || 1));
        const asked = [
          search ? JSON.stringify(search) : '',
          filter.who ? 'who ' + JSON.stringify(filter.who) : '',
          filter.from ? 'from ' + filter.from : '',
          filter.to ? 'to ' + filter.to : '',
          filter.kind ? 'kind ' + filter.kind : '',
        ]
          .filter(Boolean)
          .join(', ');
        const passes = filtered(state(), filter);
        for (const { room: chat, title, roomId, prefix } of now.values()) {
          const messages = narrowed ? chat.messages.filter(passes) : chat.messages;
          const found = searchMessages(messages, search);
          // Without words to look for, the newest of what passes.
          const hits = search
            ? found.hits.slice(0, 60)
            : messages.slice(-60).map((_, at) => ({ index: messages.length - 1 - at }));
          const taken = lines(state(), messages, found, share, refsOf(chat, prefix));
          for (const { index } of hits) {
            if (shown.has(messages[index]!.id)) continue;
            if (narrowed) taken.add(index, 900);
            else
              for (const near of neighbours(messages, index))
                taken.add(near, near === index ? 1500 : 500);
          }
          if (!taken.taken.size) continue;
          any = true;
          for (const index of taken.taken.keys()) shown.add(messages[index]!.id);
          point(roomId, messages[hits[0]!.index]!.id);
          give(roomId, `${title}, found for ${asked}`, taken.text());
        }
        if (!any) notes.push(`Nothing more matches ${defused(asked)}.`);
      }
      return spent;
    },

    /** What was asked for so far, without chats that may not be read any more. */
    text(): string {
      const now = allowed();
      const texts = given.filter(({ roomId }) => now.has(roomId)).map(({ text }) => text);
      return texts.length ? defused(JSON.stringify(texts)) : '';
    },
  };
}

export type ChatSource = ReturnType<typeof chatSource>;

/** A message an answer named as where something comes from. */
export interface CitedMessage {
  roomId: string;
  messageId: string;
  title: string;
  at: string;
}

const citation = /[ \t]*\[\s*(c\d+#\d+(?:\s*[,;]\s*c\d+#\d+)*)\s*\]/g;

/**
 * Takes the ids out of an answer. Only a message that was given to the model becomes a source,
 * so an id made up, or one written inside a message, leads nowhere.
 */
export function takeCitations(
  state: Workspace,
  chats: ChatReading['chats'],
  shown: ReadonlySet<string>,
  text: string,
): { text: string; cited: CitedMessage[] } {
  const cited = new Map<string, CitedMessage>();
  const rest = text.replace(citation, (_, ids: string) => {
    for (const id of ids.split(/[,;]/)) {
      const [prefix = '', number = ''] = id.trim().split('#');
      const chat = chats.find((entry) => entry.prefix === prefix);
      const message = state.rooms.find((room) => room.id === chat?.roomId)?.messages[
        Number(number) - 1
      ];
      if (chat && message && shown.has(message.id) && cited.size < 12)
        cited.set(message.id, {
          roomId: chat.roomId,
          messageId: message.id,
          title: chat.title,
          at: message.createdAt,
        });
    }
    return '';
  });
  return { text: rest, cited: [...cited.values()] };
}
