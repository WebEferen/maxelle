import {
  chatChoices,
  chatQuery,
  cloudService,
  documentQuery,
  matchingAgents,
  matchingChats,
  mentionQuery,
  mentionSpans,
  ofDocument,
  projectOfRoom,
  serviceAsked,
  slashQuery,
  type Agent,
  type ChatChoice,
  type Message,
  type MessageAsk,
  type Workspace,
  type offeredServices,
} from '@maxelle/core';
import type { IconName } from '../../../../packages/design-system/icons.js';

/** One line of the list over the message field. */
export interface Offer {
  key: string;
  title: string;
  note: string;
  icon?: IconName;
  agent?: Agent;
  /** What takes the place of the typed mark and word. */
  insert?: string;
  chat?: ChatChoice;
  opens?: 'model' | '/add?kind=task' | '/add?kind=event' | '/mind';
}

/** What this phone can hand a message to. */
export interface Reach {
  computer: boolean;
  cloudComputer: boolean;
}

/** What "#" offers: chats and groups, and documents when a computer is there to read them. */
export const nameable = (workspace: Workspace, reach: Reach, roomId = ''): ChatChoice[] =>
  chatChoices(workspace)
    .filter(({ kind, id }) =>
      kind === 'chat'
        ? id !== roomId && !ofDocument(workspace, id) && !projectOfRoom(workspace, id)
        : kind === 'group' || (kind === 'document' && reach.computer),
    )
    .sort((a, b) => b.at.localeCompare(a.at));

const chatNote = ({ kind, size }: ChatChoice) =>
  kind === 'document'
    ? 'Document'
    : kind === 'chat'
      ? 'Chat'
      : size === 1
        ? '1 chat'
        : `${size} chats`;
const chatIcon = { chat: 'chats', group: 'team', document: 'documents' } as const;

type Found = Offer & { needs?: keyof Reach; words?: string };
const commands: Found[] = [
  {
    key: 'team',
    icon: 'team',
    title: 'Work as a team',
    note: 'They split the work and ask each other',
    insert: 'Work on this as a team: ',
    words: 'coordinate agents',
  },
  {
    key: 'browser',
    icon: 'browser',
    title: 'Use the browser',
    note: 'Your computer does it on a website',
    insert: 'Use the browser: ',
    needs: 'computer',
  },
  {
    key: 'computer',
    icon: 'computer',
    title: 'Use my computer',
    note: 'It does something in your apps',
    insert: 'Use my computer: ',
    needs: 'computer',
  },
  {
    key: 'cloud',
    icon: 'cloud',
    title: 'Use the cloud computer',
    note: 'It works there while you do something else',
    insert: 'Use the cloud computer: ',
    needs: 'cloudComputer',
  },
  {
    key: 'task',
    icon: 'tasks',
    title: 'New task',
    note: 'Add it to your plan',
    opens: '/add?kind=task',
  },
  {
    key: 'event',
    icon: 'calendar',
    title: 'New event',
    note: 'Put it in the calendar',
    opens: '/add?kind=event',
  },
  {
    key: 'model',
    icon: 'settings',
    title: 'Model',
    note: 'What answers on this phone',
    opens: 'model',
  },
  {
    key: 'mind',
    icon: 'learn',
    title: 'What Maxelle knows',
    note: 'Memory of your agents',
    opens: '/mind',
  },
];

/** Integrations by name, and their tools once a word is typed. */
const serviceOffers = (services: ReturnType<typeof offeredServices>, wanted: string): Found[] => [
  ...services.map(
    ({ id, name, on, cloud }): Found => ({
      key: 'service:' + id,
      icon: 'mcp',
      title: name,
      note: 'On ' + on + (cloud ? ' and in the cloud' : ''),
      insert: `Use ${name}: `,
    }),
  ),
  ...(wanted
    ? services.flatMap(({ id, name, tools }) =>
        tools.map(
          (tool): Found => ({
            key: `tool:${id}:${tool.name}`,
            icon: 'custom',
            title: tool.name,
            note: tool.description || name,
            insert: `Use ${name} ${tool.name}: `,
            words: `${name} ${tool.name.replace(/[_-]/g, ' ')}`,
          }),
        ),
      )
    : []),
];

const named = (chats: readonly ChatChoice[], query: string): Offer[] =>
  matchingChats(chats, query)
    .slice(0, 15)
    .map((choice) => ({
      key: choice.kind + choice.id,
      icon: chatIcon[choice.kind as keyof typeof chatIcon],
      title: '#' + choice.title,
      note: chatNote(choice),
      insert: `#${choice.title} `,
      chat: choice,
    }));

/** The list for the "@", "#", "!" or "/" being typed before the caret, and where that begins. */
export function offers(
  text: string,
  caret: number,
  from: {
    agents: readonly Agent[];
    /** Who is in this conversation. Nobody yet in a new one. */
    members: readonly string[];
    chats: readonly ChatChoice[];
    picked: readonly { title: string }[];
    /** Integrations of the computers. */
    services: ReturnType<typeof offeredServices>;
    reach: Reach;
  },
): { start: number; found: Offer[] } {
  const chat = chatQuery(text, caret);
  // A picked title followed by more words is the message going on.
  if (chat && !from.picked.some(({ title }) => chat.query.startsWith(title + ' ')))
    return {
      start: chat.start,
      found: named(from.chats, chat.query),
    };
  const paper = documentQuery(text, caret);
  if (paper)
    return {
      start: paper.start,
      found: named(
        from.chats.filter(({ kind }) => kind === 'document'),
        paper.query,
      ),
    };
  const slash = slashQuery(text, caret);
  if (slash) {
    const wanted = slash.query.toLocaleLowerCase();
    return {
      start: slash.start,
      found: [
        ...commands.filter(({ needs }) => !needs || from.reach[needs]),
        ...(from.reach.computer ? serviceOffers(from.services, wanted) : []),
      ].filter(({ title, words = '' }) => `${title} ${words}`.toLocaleLowerCase().includes(wanted)),
    };
  }
  const agent = mentionQuery(text, caret);
  return agent
    ? {
        start: agent.start,
        found: matchingAgents(from.agents, agent.query).map((entry) => ({
          key: entry.id,
          agent: entry,
          title: '@' + entry.name,
          note:
            entry.role +
            (from.members.length && !from.members.includes(entry.id) ? ', will join' : ''),
          insert: `@${entry.name} `,
        })),
      }
    : { start: caret, found: [] };
}

/** Where the caret stands after an edit, from the two texts alone. */
export function caretAfter(before: string, after: string): number {
  const shorter = Math.min(before.length, after.length);
  let same = 0;
  while (same < shorter && before[same] === after[same]) same++;
  let tail = 0;
  while (tail < shorter - same && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  return after.length - tail;
}

/** What a computer does, or the cloud with an integration it may use, so that no model on the phone is asked first. */
export function forComputer(
  workspace: Workspace,
  { text, mentions = [] }: Message,
): Pick<MessageAsk, 'computer' | 'service'> | undefined {
  const service = serviceAsked(workspace, text);
  if (service) return cloudService(workspace, service) ? { service } : { computer: true, service };
  if (/^\s*use (the browser|my computer|the cloud computer)\s*:/i.test(text))
    return { computer: true };
  return mentions.some(({ kind }) => kind === 'document') ? {} : undefined;
}

/** One Backspace that reaches a name takes the whole of it. */
export function erased(before: string, after: string, titles: readonly string[]): string {
  if (after.length !== before.length - 1) return after;
  let at = 0;
  while (at < after.length && before[at] === after[at]) at++;
  if (before.slice(at + 1) !== after.slice(at)) return after;
  const span = mentionSpans(before, titles, '#').find(({ start, end }) => at >= start && at < end);
  return span ? before.slice(0, span.start) + before.slice(span.end) : after;
}
