/** What a message is, and what it is tied to. Found by rules on this computer, without a model. */
import { fold } from './knowledge.js';
import { indexOf, neighbours, sameWord } from './message-search.js';
import type { Message, Room, Workspace } from './types.js';

export const messageKinds = ['decision', 'file', 'link', 'task', 'document', 'question'] as const;
export type MessageKind = (typeof messageKinds)[number];

export interface MessageFilter {
  /** An author, or a name the message speaks of. */
  who?: string;
  /** Days as "2026-03-12" or months as "2026-03", both ends included. */
  from?: string;
  to?: string;
  kind?: MessageKind;
}

// Accents are folded away before these are tried.
const decided =
  /(?<![\p{L}])(?:ustalamy|ustalilism|ustalon|decyzja|zdecydowal|zdecydowan|postanawia|postanowil|decydujemy|zatwierdza|zatwierdzon|akceptuj|stanelo na|umawiamy sie|we decided|decided|decision|we agreed|agreed to|agreed on|let'?s go with|we(?:'ll| will) go with|approved|settled on)/u;
const tasked =
  /(?<![\p{L}])(?:do zrobienia|zadanie:|todo|to do:|action item|przypomnij|remind me|trzeba do)/u;
const address = /https?:\/\/[^\s<>()"']+/g;

const kinds = new WeakMap<Message, ReadonlySet<MessageKind>>();
export function kindsOf(message: Message): ReadonlySet<MessageKind> {
  let found = kinds.get(message);
  if (!found) {
    const { folded } = indexOf(message);
    const made = new Set<MessageKind>();
    if (decided.test(folded)) made.add('decision');
    if (message.files?.length) made.add('file');
    if (message.sources?.length) made.add('document');
    if (folded.includes('http') && message.text.match(address)) made.add('link');
    if (message.plan || tasked.test(folded)) made.add('task');
    if (/\?\s*$/.test(message.text)) made.add('question');
    kinds.set(message, (found = made));
  }
  return found;
}

export function authorOf(state: Workspace, message: Message): string {
  if (message.role === 'user') return state.profile.name || 'User';
  return state.agents.find((agent) => agent.id === message.agentId)?.name ?? 'Agent';
}

/** Whether a message passes what was asked of it beside the words. */
export function filtered(state: Workspace, filter: MessageFilter): (message: Message) => boolean {
  const who = fold(filter.who ?? '').trim();
  const names = who.split(/\s+/).filter((name) => name.length > 1);
  const { from, to, kind } = filter;
  return (message) => {
    const day = message.createdAt.slice(0, 10);
    if (from && day.slice(0, from.length) < from) return false;
    if (to && day.slice(0, to.length) > to) return false;
    if (kind && !kindsOf(message).has(kind)) return false;
    if (!names.length) return true;
    const author = fold(authorOf(state, message));
    if (author === who || (who === 'user' && message.role === 'user')) return true;
    const words = [...indexOf(message).counts.keys()];
    return names.every((name) => words.some((word) => word === name || sameWord(name, word)));
  };
}

interface Ties {
  /** Messages that hold one word. */
  words: Map<string, number[]>;
  files: Map<string, number[]>;
  links: Map<string, number[]>;
}
// A room's list of messages is never changed in place, so it is the key.
const rooms = new WeakMap<readonly Message[], Ties>();
function tiesOf(messages: readonly Message[]): Ties {
  let ties = rooms.get(messages);
  if (ties) return ties;
  ties = { words: new Map(), files: new Map(), links: new Map() };
  const add = (map: Map<string, number[]>, key: string, index: number) => {
    const list = map.get(key);
    if (!list) map.set(key, [index]);
    else if (list.at(-1) !== index) list.push(index);
  };
  messages.forEach((message, index) => {
    for (const word of indexOf(message).counts.keys())
      if (word.length > 4) add(ties.words, word, index);
    for (const file of message.files ?? []) add(ties.files, file.name.toLowerCase(), index);
    for (const link of message.text.match(address) ?? []) add(ties.links, link, index);
  });
  rooms.set(messages, ties);
  return ties;
}

export interface MessageTie {
  tie: 'reply' | 'same file' | 'same link' | 'same topic' | 'task';
  /** A message of the same chat. Missing for a task. */
  index?: number;
  title?: string;
}

const most = 3;

export function tiesFrom(state: Workspace, room: Room, at: number): MessageTie[] {
  const { messages } = room;
  const message = messages[at];
  if (!message) return [];
  const ties = tiesOf(messages);
  const found: MessageTie[] = [];
  const seen = new Set([at]);
  const add = (tie: MessageTie['tie'], indexes: readonly number[]) => {
    let taken = 0;
    // The newest first: what was said of it later is what a person wants.
    for (let next = indexes.length - 1; next >= 0 && taken < most; next--) {
      const index = indexes[next]!;
      if (seen.has(index)) continue;
      seen.add(index);
      found.push({ tie, index });
      taken++;
    }
  };
  add('reply', neighbours(messages, at));
  for (const file of message.files ?? [])
    add('same file', ties.files.get(file.name.toLowerCase()) ?? []);
  for (const link of message.text.match(address) ?? [])
    add('same link', ties.links.get(link) ?? []);
  // Words few messages hold say more about what two of them share.
  const rare = [...indexOf(message).counts.keys()]
    .map((word) => ties.words.get(word))
    .filter((list): list is number[] => !!list && list.length > 1 && list.length <= 40)
    .sort((a, b) => a.length - b.length)
    .slice(0, 6);
  const shared = new Map<number, number>();
  for (const list of rare)
    for (const index of list) shared.set(index, (shared.get(index) ?? 0) + 1);
  add(
    'same topic',
    [...shared]
      .filter(([, count]) => count > 1)
      .sort(([, a], [, b]) => a - b)
      .map(([index]) => index),
  );
  for (const task of state.tasks)
    if (task.source?.roomId === room.id && task.source.messageId === message.id)
      found.push({ tie: 'task', title: task.title });
  return found;
}
