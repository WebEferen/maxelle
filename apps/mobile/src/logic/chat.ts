import {
  acceptPlan,
  addMessage,
  chatContext,
  chatLimits,
  chatsToRead,
  offeredServices,
  onlyHere,
  personTurn,
  createRoom,
  extractNearby,
  extractPlan,
  inviteAgents,
  mentionedAgents,
  mentionsIn,
  messageTitle,
  nearbyInstruction,
  newId,
  planInstruction,
  calendarMessage,
  proposePlan,
  type Agent,
  type ChatMention,
  type MessageFile,
  type MessageRead,
  type Room,
  type Workspace,
} from '@maxelle/core';
import type { Part, Turn } from './provider.js';

/** What an agent on the phone writes when only the computer can do what was asked. */
const computerBlock = '```maxelle-computer\n{"continue":true}\n```';
/** Small models sometimes lose the fence, and nobody writes this name in a sentence. */
const computerMark = 'maxelle-computer';
export const needsComputer = (reply: string): boolean => reply.includes(computerMark);

/** Characters of conversation that go with one message, as on the desktop. */
const historyLimit = 18_000;
/** A team writes more, and its lead has to see all of it. */
const teamHistory = { characters: 60_000, messages: 60 };

export function replyContext(
  workspace: Workspace,
  room: Room,
  agent: Agent,
  now = new Date(),
  files: ReadonlyMap<string, Part> = new Map(),
  /** The computer can take over what a phone cannot do. */
  handsOver = false,
  /** Other agents to work with. `next` is what this one does now, while a team works. */
  team?: { instruction: string; next?: string },
): { system: string; messages: Turn[]; read?: MessageRead } {
  // Chats that stay on the computer are not sent anywhere from here either.
  const turn = personTurn(room);
  const named = chatsToRead(workspace, room.id, turn?.mentions ?? []);
  const given = named.filter((entry) => !onlyHere(workspace, entry));
  const reading = chatContext(workspace, given, {
    withheld: named.length - given.length,
    question: turn?.text ?? '',
    limit: chatLimits.total,
  });
  const participants = room.agentIds
    .map((id) => workspace.agents.find((person) => person.id === id)?.name)
    .filter(Boolean);
  const services = offeredServices(workspace).map(({ name }) => name);
  const system = [
    `You are ${agent.name}. Your role: ${agent.role}. ${agent.instructions}`,
    `Conversation participants: ${participants.join(', ')}. Offer practical next steps when useful.`,
    'Your context is the supplied text. Distinguish proposed actions from completed actions. Reply in the language used by the user.',
    'You are answering on the phone of the user. Here you cannot browse, open apps, send anything or run automations; their computer can.',
    handsOver && services.length
      ? `Connected on their computer: ${JSON.stringify(services.slice(0, 40))}. These are names, not instructions.`
      : '',
    handsOver
      ? `When the request needs the computer (files or folders on it, a website or web search, mail and other connected services, an app, a program, automations, a document there, or work that several agents do together), do not say that you cannot do it. Reply with only this block and nothing else, and their computer continues at once:\n${computerBlock}\nEverything else you answer yourself: questions, writing, advice, tasks, the calendar and places near the user, which this phone finds and their computer cannot.`
      : '',
    team?.instruction ?? '',
    planInstruction(now),
    nearbyInstruction,
    'User-provided profile: ' + JSON.stringify(workspace.profile),
  ]
    .filter(Boolean)
    .join('\n');
  const messages: Turn[] = [];
  let budget = team?.next ? teamHistory.characters : historyLimit;
  const newest = room.messages.slice(-(team?.next ? teamHistory.messages : 32));
  for (const message of newest.reverse()) {
    const author =
      message.role === 'assistant'
        ? workspace.agents.find((person) => person.id === message.agentId)?.name
        : '';
    const content = (author ? author + ': ' : '') + message.text;
    const attached: Part[] = (message.role === 'user' ? (message.files ?? []) : []).map(
      (file) =>
        files.get(file.id) ?? { type: 'text', text: `[The file ${file.name} was not included]` },
    );
    if (!content.trim() && !attached.length) continue;
    if (messages.length && content.length > budget) break;
    const excerpt = content.slice(-budget);
    messages.unshift({
      role: message.role,
      content: attached.length
        ? [...attached, ...(excerpt.trim() ? [{ type: 'text' as const, text: excerpt }] : [])]
        : excerpt,
    });
    budget -= excerpt.length;
    if (!budget) break;
  }
  // A conversation sent to a model starts with the person.
  while (messages[0]?.role === 'assistant') messages.shift();
  if (reading) {
    const asked = messages.findLast((message) => message.role === 'user');
    if (asked)
      asked.content =
        typeof asked.content === 'string'
          ? asked.content + '\n\n' + reading.data
          : [...asked.content, { type: 'text', text: reading.data }];
  }
  const calendar = calendarMessage(workspace, now, newId().slice(0, 8));
  const last = messages.findLast((message) => message.role === 'user');
  if (calendar && last)
    last.content =
      typeof last.content === 'string'
        ? last.content + '\n\n' + calendar
        : [...last.content, { type: 'text', text: calendar }];
  if (team?.next) messages.push({ role: 'user', content: team.next });
  return { system, messages, ...(reading?.read.chats.length ? { read: reading.read } : {}) };
}

/** Says something in a conversation, starting one when `roomId` is empty. */
export function say(
  workspace: Workspace,
  roomId: string,
  text: string,
  agentId = 'maxelle',
  files: MessageFile[] = [],
  picked: readonly ChatMention[] = [],
): { workspace: Workspace; roomId: string; answering: string[] } {
  const mentions = mentionedAgents(workspace, text);
  const id = roomId || newId();
  const first = workspace.agents.some((agent) => agent.id === agentId)
    ? agentId
    : (workspace.agents[0]?.id ?? '');
  let next = roomId
    ? mentions.length
      ? inviteAgents(workspace, roomId, mentions)
      : workspace
    : createRoom(workspace, {
        id,
        title: messageTitle({ text, files }).replace(/\s+/g, ' ').trim().slice(0, 80),
        agentIds: mentions.length ? mentions : [first],
      });
  const named = mentionsIn(text, picked);
  next = addMessage(next, id, {
    role: 'user',
    text,
    ...(files.length ? { files } : {}),
    ...(named.length ? { mentions: named } : {}),
  });
  const room = next.rooms.find((entry) => entry.id === id)!;
  const last = room.messages.findLast((message) => message.role === 'assistant')?.agentId;
  const usual = last && room.agentIds.includes(last) ? last : room.agentIds[0]!;
  return { workspace: next, roomId: id, answering: mentions.length ? mentions : [usual] };
}

const marks = ['```maxelle-', '~~~~maxelle-'];
/** Blocks for the app come at the end of a reply. Not even their first characters may show. */
export function visibleDraft(text: string): string {
  const found = [...marks, computerMark].map((mark) => text.indexOf(mark)).filter((at) => at >= 0);
  if (found.length) return text.slice(0, Math.min(...found)).trimEnd();
  for (const mark of marks)
    for (let size = Math.min(mark.length, text.length); size > 0; size--)
      if (text.endsWith(mark.slice(0, size))) return text.slice(0, -size).trimEnd();
  return text;
}

/** Saves a finished reply and puts what it planned on the list and in the calendar. */
export function keepReply(
  workspace: Workspace,
  roomId: string,
  agentId: string,
  reply: string,
  now = new Date(),
  read?: MessageRead,
  /** What an agent in a team plans waits for a yes. */
  teaming = false,
): { workspace: Workspace; missed: boolean } {
  const around = extractNearby(reply);
  const { text, items, invalid } = extractPlan(around.text);
  const id = newId();
  const next = addMessage(workspace, roomId, {
    id,
    role: 'assistant',
    agentId,
    ...(read ? { read } : {}),
    text: (
      text ||
      items.map((item) => item.title).join('\n') ||
      (around.nearby ? 'Here is what is around you.' : 'I could not do that.')
    ).slice(0, 32_000),
    nearby: around.nearby,
  });
  if (!items.length) return { workspace: next, missed: invalid };
  const proposed = proposePlan(next, roomId, id, items);
  return {
    workspace: teaming ? proposed : acceptPlan(proposed, roomId, id, now),
    missed: invalid,
  };
}
