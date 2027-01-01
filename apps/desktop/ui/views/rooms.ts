import { automationCard } from './automation-card.js';
import { actCard } from './act-card.js';
import { connectCard } from './connect-card.js';
import {
  folderAskCard,
  folderBadge,
  folderChanges,
  folderConsentCard,
  folderLive,
  folderMenu,
  folderRunning,
} from './folder-card.js';
import { listCard } from './list-card.js';
import { copyNote, workCard } from './work-card.js';
import { labelOf } from './models.js';
import { providerCard } from './provider-card.js';
import {
  chatTitles,
  fromLine,
  mentionChips,
  postCard,
  readChips,
  shareCard,
  type ChatTitles,
} from './chat-cards.js';
import { planCard } from './plan-card.js';
import { meetingCard } from './meeting.js';
import { memoryCard } from './memory-card.js';
import { recallCard } from './recall-card.js';
import { controlCard, liveControl, workStrip } from './control-card.js';
import { permitCard } from './permit-card.js';
import { emptyConversations } from './empty.js';
import { fileCards } from './file-card.js';
import { micButton } from './mic.js';
import {
  messageTitle,
  oneLine,
  unreadCount,
  type Agent,
  type Message,
  type MessageStep,
  type Room,
  type RoomGroup,
  type Workspace,
  listedRooms,
  meetingOfRoom,
  ofDocument,
  projectOfRoom,
  namesOf,
} from '@maxelle/core';
import type { UIState } from '../types.js';
import {
  escapeText as e,
  icon,
  action as btn,
  button as controlButton,
  field,
  input,
  menu,
  select,
  selectField,
  type IconName,
} from '@maxelle/design-system';
import { agentFace, avatar, dateKey, prettyDate, shiftDay } from '../view-helpers.js';
import { button, submit, findAgent, aboutFace, face, studioHead } from './shared.js';
import { composer } from '../composer.js';
import { modelLine } from '../model-line.js';
import { onlyYourWords } from '../assistants.js';
import { otherAssistant } from '@maxelle/providers/catalog';
import { renderMarkdown, renderPlain } from '../markdown.js';
import { replyProblem } from '../reply-error.js';
import { queuedMessages } from '../message-queue.js';
import { teamCard } from './team-card.js';

const empty = (text: string) => '<p class="empty">' + e(text) + '</p>';

const ownName = (s: Workspace, id: string) => findAgent(s, id)?.name || 'Me';

function timeOf(instant: string) {
  return new Date(instant).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}
function dateGroup(key: string) {
  const today = dateKey();
  if (key === today) return 'Today';
  if (key === shiftDay(today, -1)) return 'Yesterday';
  return prettyDate(key, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' });
}

function peopleFor(s: Workspace, room: Room) {
  return room.agentIds.map((id) => findAgent(s, id)).filter((a): a is Agent => a !== undefined);
}
function faceStack(agents: Agent[]) {
  return (
    '<span class="face-stack" aria-hidden="true">' +
    agents
      .slice(0, 3)
      .map((a) => face(a, true))
      .join('') +
    (agents.length > 3 ? '<span class="face-overflow">+' + (agents.length - 3) + '</span>' : '') +
    '</span>'
  );
}

function roomMenu(room: Room) {
  return menu({
    label: '⋯',
    className: 'thread-menu',
    attrs: { id: 'thread-menu-' + room.id, 'aria-label': 'Options for ' + room.title },
    items: [
      { label: room.pinned ? 'Unpin' : 'Pin to top', action: 'thread-pin', id: room.id },
      { label: 'Rename', action: 'thread-rename', id: room.id },
      { label: 'Move to group', action: 'thread-move', id: room.id },
      { label: room.muted ? 'Unmute' : 'Mute', action: 'thread-mute', id: room.id },
      { label: 'Delete', action: 'thread-delete', id: room.id },
    ],
  });
}

function unreadBadge(count: number) {
  return count
    ? '<span class="thread-unread">' + count + '<span class="sr-only"> unread</span></span>'
    : '';
}

const latest = (room: Room) => room.messages.at(-1)?.createdAt || room.createdAt;

/** The second line never repeats a title that was taken from the only message. */
export function roomSummary(s: Workspace, room: Room): string {
  const names = peopleFor(s, room)
    .map((a) => a.name)
    .join(', ');
  const last = room.messages.at(-1);
  if (!last) return names;
  const text = oneLine(messageTitle(last));
  const title = oneLine(room.title);
  if (text === title || (room.messages.length === 1 && text.startsWith(title))) return names;
  const author = last.role === 'user' ? 'You' : findAgent(s, last.agentId)?.name;
  return (author ? author + ': ' : '') + text.slice(0, 240);
}

function roomRow(s: Workspace, room: Room, namesGroup = false) {
  const group = namesGroup && s.roomGroups?.find(({ id }) => id === room.groupId)?.name;
  const instant = latest(room);
  const unread = unreadCount(room);
  const sameDay = dateKey(new Date(instant)) === dateKey();
  return (
    '<div class="thread-row' +
    (unread ? ' is-unread' : '') +
    '" data-motion="room:' +
    e(room.id) +
    '"><button type="button" class="log-entry" data-action="room" data-id="' +
    e(room.id) +
    '">' +
    faceStack(peopleFor(s, room)) +
    '<span class="log-copy"><strong>' +
    e(room.title) +
    '</strong><span>' +
    (room.muted ? 'Muted · ' : '') +
    (group ? e(group) + ' · ' : '') +
    e(roomSummary(s, room)) +
    '</span></span>' +
    '<span class="thread-meta"><time datetime="' +
    e(instant) +
    '">' +
    e(
      sameDay
        ? timeOf(instant)
        : new Date(instant).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    ) +
    '</time>' +
    unreadBadge(unread) +
    '</span></button>' +
    roomMenu(room) +
    '</div>'
  );
}

function groupSection(
  s: Workspace,
  group: RoomGroup,
  rooms: Room[],
  collapsed: boolean,
  take: (rooms: Room[]) => Room[],
) {
  const unread = rooms.reduce((sum, room) => sum + (room.muted ? 0 : unreadCount(room)), 0);
  return (
    '<section class="log-group thread-group" data-group-id="' +
    e(group.id) +
    '"><header class="thread-group-head"><h2>' +
    '<button type="button" class="thread-group-toggle" data-action="thread-toggle-group" data-id="' +
    e(group.id) +
    '" aria-expanded="' +
    !collapsed +
    '">' +
    icon('right') +
    '<span>' +
    e(group.name) +
    '</span><small>' +
    rooms.length +
    '</small>' +
    (collapsed ? unreadBadge(unread) : '') +
    '</button></h2>' +
    menu({
      label: '⋯',
      className: 'thread-menu',
      attrs: { id: 'thread-group-menu-' + group.id, 'aria-label': 'Options for ' + group.name },
      items: [
        { label: 'Rename group', action: 'thread-rename-group', id: group.id },
        { label: 'Delete group', action: 'thread-delete-group', id: group.id },
      ],
    }) +
    '</header>' +
    (collapsed
      ? ''
      : rooms.length
        ? take(rooms)
            .map((room) => roomRow(s, room))
            .join('')
        : empty(
            s.rooms.some((room) => room.groupId === group.id)
              ? 'The conversations of this group are pinned.'
              : 'No conversations here. Use a conversation menu to move one in.',
          )) +
    '</section>'
  );
}

/** Conversations and messages come in parts of this size, so long histories open fast. */
export const part = 40;

/** Search appears once a list is long enough to need it. */
const searchAfter = 8;

function matches(s: Workspace, room: Room, query: string) {
  return [room.title, ...peopleFor(s, room).map((a) => a.name), ...room.messages.map((m) => m.text)]
    .join('\n')
    .toLocaleLowerCase()
    .includes(query);
}

export function roomList(
  s: Workspace,
  collapsed: ReadonlySet<string> = new Set(),
  search = '',
  limit = part,
  /** Otherwise all of them stand by day, the newest first. */
  byGroup = false,
) {
  s = { ...s, rooms: listedRooms(s) };
  const searchable = s.rooms.length > searchAfter;
  const query = searchable ? search.trim().toLocaleLowerCase() : '';
  const rooms = s.rooms
    .filter((room) => !query || matches(s, room, query))
    .sort((a, b) => Date.parse(latest(b)) - Date.parse(latest(a)));
  let left = limit;
  let cut = false;
  const take = (list: Room[]) => {
    const shown = list.slice(0, left);
    left -= shown.length;
    cut ||= shown.length < list.length;
    return shown;
  };
  const top = take(rooms.filter((room) => room.pinned));
  const pinned = top.length
    ? '<section class="log-group"><h2>Pinned</h2>' +
      top.map((room) => roomRow(s, room, true)).join('') +
      '</section>'
    : '';
  const newest = (id: string) => rooms.findIndex((room) => room.groupId === id && !room.pinned);
  const place = (id: string) => (newest(id) < 0 ? Infinity : newest(id));
  const groups = byGroup
    ? (s.roomGroups ?? []).toSorted((a, b) =>
        place(a.id) === place(b.id) ? 0 : place(a.id) - place(b.id),
      )
    : [];
  const grouped = groups
    .map((group) => {
      const members = rooms.filter((room) => room.groupId === group.id && !room.pinned);
      // While searching, empty groups leave and folded ones open.
      return query && !members.length
        ? ''
        : groupSection(s, group, members, !query && collapsed.has(group.id), take);
    })
    .join('');
  const days = new Map<string, Room[]>();
  for (const room of take(rooms.filter((item) => !(byGroup && item.groupId) && !item.pinned))) {
    const key = dateKey(new Date(latest(room)));
    const day = days.get(key);
    if (day) day.push(room);
    else days.set(key, [room]);
  }
  const ungrouped = Array.from(
    days,
    ([key, records]) =>
      '<section class="log-group"><h2>' +
      e(dateGroup(key)) +
      '</h2>' +
      records.map((room) => roomRow(s, room, true)).join('') +
      '</section>',
  ).join('');
  const lines =
    pinned +
    grouped +
    (ungrouped || (groups.length && !query)
      ? groups.length
        ? '<div class="log-ungrouped" data-group-id="">' +
          ungrouped +
          '<p class="drop-hint">Drop here to remove from the group</p></div>'
        : ungrouped
      : '');
  const first = query
    ? empty('No conversations match.')
    : emptyConversations(
        btn('go', 'Start a conversation', { id: 'home', className: 'studio-secondary' }),
      );
  return (
    '<section class="page studio-page log-page">' +
    studioHead(
      'Conversations',
      '<div class="thread-head-actions">' +
        btn('go', 'New conversation', { id: 'home', className: 'studio-cta', pictogram: 'plus' }) +
        menu({
          label: '',
          icon: icon('more'),
          attrs: { id: 'conversations-menu', 'aria-label': 'More options', title: 'More options' },
          items: [
            ...(s.roomGroups?.length
              ? [{ label: byGroup ? 'Show newest first' : 'Show by group', action: 'thread-order' }]
              : []),
            { label: 'New group', action: 'thread-new-group' },
          ],
        }) +
        '</div>',
    ) +
    (searchable
      ? '<input type="text" id="room-search" class="log-search" role="searchbox" aria-label="Search conversations" placeholder="Search conversations" autocomplete="off" value="' +
        e(search) +
        '">'
      : '') +
    '<div class="log-list">' +
    (lines || first) +
    '</div>' +
    (cut
      ? '<div class="log-more">' +
        btn('rooms-more', 'Show more', { className: 'studio-text' }) +
        '</div>'
      : '') +
    '</section>'
  );
}

function stepStrip(steps: readonly MessageStep[] | undefined) {
  if (!steps?.length) return '';
  const items = steps
    .map((item) =>
      // What was read or run in a folder stays on the computer that did it.
      item.connector === 'folder'
        ? '<p class="folder-step">' + icon('folder') + '<span>' + e(item.tool) + '</span></p>'
        : '<details class="turn-step"><summary>' +
          icon('mcp') +
          '<span>' +
          e(item.connectorName + ' · ' + item.tool) +
          '</span>' +
          (item.status === 'error' ? '<strong>Failed</strong>' : '') +
          icon('right') +
          '</summary><pre>' +
          e(item.detail) +
          '</pre></details>',
    )
    .join('');
  return '<div class="turn-steps">' + items + '</div>';
}

/** Which parts of documents and which chats the reply was given. A click opens them. */
function sourceChips(s: Workspace, message: Message, titles: ChatTitles) {
  const { id, sources = [] } = message;
  const read = readChips(message, titles);
  if (!sources.length && !read) return '';
  const chips = sources
    .map(({ documentId, part, range }, index) => {
      const title = s.documents?.find((entry) => entry.id === documentId)?.title;
      const place = range ?? part;
      return controlButton({
        className: 'msg-source',
        icon: icon('documents'),
        label:
          title === undefined
            ? 'Document not on this computer'
            : title + (place ? ' · ' + place : ''),
        disabled: title === undefined,
        attrs: { 'data-action': 'document-source', 'data-id': id + '|' + index },
      });
    })
    .join('');
  return '<div class="msg-sources" role="group" aria-label="Sources">' + chips + read + '</div>';
}

const groupGap = 5 * 60_000;

function iconButton(command: string, id: string, label: string, pictogram: IconName) {
  return controlButton({
    variant: 'icon',
    icon: icon(pictogram),
    attrs: { 'data-action': command, 'data-id': id, 'aria-label': label, title: label },
  });
}

const clock = (instant: string) =>
  '<time datetime="' + e(instant) + '">' + e(timeOf(instant)) + '</time>';

function messageTools(m: Message, saved: boolean) {
  return (
    '<div class="msg-tools" role="group" aria-label="Message actions">' +
    (m.role === 'user' ? clock(m.createdAt) : '') +
    iconButton('copy-message', m.id, 'Copy message', 'copy') +
    // Words of another assistant never become a task or a memory.
    (m.outside
      ? ''
      : iconButton(
          'extract-task',
          m.id,
          saved ? 'View task' : 'Create task',
          saved ? 'check' : 'tasks',
        ) +
        menu({
          label: '',
          icon: icon('more'),
          attrs: { id: 'msg-more-' + m.id, 'aria-label': 'More actions', title: 'More actions' },
          items: [{ label: 'Save to memory', action: 'save-memory', id: m.id }],
        })) +
    '</div>'
  );
}

/** Where the shown part of a conversation starts. */
export const firstShown = (room: Room, since?: ReadonlyMap<string, number>) =>
  Math.max(0, Math.min(since?.get(room.id) ?? Infinity, room.messages.length - part));

/** Who gets the files, as the question before sending them names it. */
const companies: Record<string, string> = {
  openai: 'OpenAI',
  gemini: 'Google',
  maxelle: 'Maxelle',
};
const companyOf = (provider: string): string => companies[provider] ?? labelOf(provider);
/** Who reads what is sent. The models of a Maxelle plan belong to others. */
export const receiverOf = (provider: string): string =>
  provider === 'maxelle' ? 'OpenAI or Anthropic' : companyOf(provider);
export function thread(
  s: Workspace,
  room: Room,
  { connects, look, since, social, folders, permits, offers, visits }: UIState,
) {
  const from = firstShown(room, since);
  const last = room.messages.length - 1;
  const saved = new Set(
    s.tasks.filter((t) => t.source?.roomId === room.id).map((t) => t.source?.messageId),
  );
  const names = s.agents.map((a) => a.name);
  const titles = chatTitles(s);
  let previous: Message | undefined;
  const earlier = from
    ? '<div class="earlier">' +
      btn('earlier', 'Earlier messages', { className: 'studio-text' }) +
      '</div>'
    : '';
  const shown = room.messages
    .slice(from)
    .map((m, offset) => {
      const index = from + offset;
      const assistant = m.role === 'assistant';
      const agent = findAgent(s, m.agentId);
      const day = dateKey(new Date(m.createdAt));
      const newDay = !previous || day !== dateKey(new Date(previous.createdAt));
      const start =
        newDay ||
        previous?.role !== m.role ||
        previous.agentId !== m.agentId ||
        Date.parse(m.createdAt) - Date.parse(previous.createdAt) > groupGap;
      previous = m;
      const name = assistant ? agent?.name || 'Agent' : 'You';
      return (
        (newDay ? '<div class="room-date"><span>' + e(dateGroup(day)) + '</span></div>' : '') +
        '<article class="msg ' +
        (assistant ? 'is-agent' : 'is-self') +
        (start ? ' is-start' : '') +
        (index === last ? ' is-latest' : '') +
        '" data-message="' +
        e(m.id) +
        // Only messages that can be new may enter with a motion.
        (last - index < part ? '" data-motion="message:' + e(m.id) : '') +
        '">' +
        (assistant && start
          ? aboutFace(agent) +
            '<div class="msg-head"><strong>' +
            e(name) +
            '</strong>' +
            clock(m.createdAt) +
            '</div>'
          : '<span class="sr-only">' + e(name) + '</span>') +
        fromLine(m, titles) +
        (m.text
          ? '<div class="msg-body">' +
            (assistant
              ? renderMarkdown(m.outside?.text ?? m.text, m.id, names)
              : renderPlain(
                  m.text,
                  names,
                  mentionChips(m, titles, (id) => !!projectOfRoom(s, id)),
                )) +
            '</div>'
          : '') +
        (m.nearby
          ? '<p class="msg-from">Open this chat on your phone to see places near you.</p>'
          : '') +
        sourceChips(s, m, titles) +
        fileCards(m.files, look) +
        planCard(s, m) +
        automationCard(s, m) +
        connectCard(m, connects?.of(m.id)) +
        providerCard(s, m, offers) +
        meetingCard(m) +
        folderAskCard(m, agent?.name ?? 'This agent', !!folders?.of(room.id)?.folder) +
        actCard(m, m.act?.question, { post: social?.post(m.id), look }) +
        recallCard(s, m) +
        (visits?.card(m.id) ?? '') +
        postCard(s, m, titles) +
        (permitCard(s, m, permits) || controlCard(s, m)) +
        memoryCard(s, m) +
        workStrip(m.work, m.id) +
        stepStrip(m.steps) +
        messageTools(m, saved.has(m.id)) +
        '</article>'
      );
    })
    .join('');
  return earlier + shown;
}

function agentsButton(agents: Agent[]) {
  const count = agents.length === 1 ? '1 agent' : agents.length + ' agents';
  const label = count + ', ' + agents.map((a) => a.name).join(', ') + '. Invite agents';
  return (
    '<button type="button" class="jx-button jx-button--ghost chat-agents" data-action="invite" data-id="" aria-label="' +
    e(label) +
    '" title="' +
    e(label) +
    '">' +
    faceStack(agents) +
    '<span>' +
    count +
    '</span>' +
    icon('plus') +
    '</button>'
  );
}

function speakerControl(agents: Agent[], speaker: Agent) {
  return agents.length > 1
    ? '<span class="composer-who">' +
        face(speaker, true) +
        select({
          name: 'speaker',
          options: agents,
          value: speaker.id,
          attrs: { 'aria-label': 'Replying agent', title: 'Reply from' },
        }) +
        '</span>'
    : '<span class="composer-who is-fixed">' +
        face(speaker, true) +
        '<span>' +
        e(speaker.name) +
        '</span></span>';
}

export function replyError(raw: string) {
  const problem = replyProblem(raw);
  return (
    '<div class="reply-error" role="status"><span>' +
    e(problem.text) +
    '</span>' +
    (problem.retry ? button('retry', 'Retry', '', 'studio-text') : '') +
    (problem.access ? button('control-access', 'Open permissions', '', 'studio-text') : '') +
    (problem.chooseModel ? button('choose-model', 'Choose model', '', 'studio-text') : '') +
    '</div>'
  );
}

export function roomView(s: Workspace, room: Room, ui: UIState) {
  const agents = peopleFor(s, room);
  const speaker = agents.find((a) => a.id === ui.speaker) || agents[0];
  const busy = ui.busy.has(room.id);
  const error = ui.errors.get(room.id);
  const live = ui.control?.of(room.id);
  const activeAgent = ui.busy.get(room.id) ?? speaker.id;
  const writers = ui.writing.get(room.id) ?? [{ key: room.id, agentId: activeAgent }];
  const project = projectOfRoom(s, room.id);
  const toShare = busy ? undefined : ui.toShare?.(room.id);
  const folder = ui.folders?.of(room.id);
  const made = ui.work?.of(room.id);
  // In a copy of its own a finished change is part of the work, and only stopped ones wait.
  const loose = !made || folder?.changes.some(({ state }) => state !== 'accepted');
  const working = ui.folders?.live(room.id);
  const consent = busy ? undefined : ui.folders?.consents.get(room.id);
  const teamOpened = !!ui.openLists?.has('team:' + room.id);
  const intro =
    '<div class="room-silence">' +
    faceStack(agents) +
    '<h2>What’s on your mind?</h2><p>Send a message to ' +
    e(speaker.name) +
    ' or save a note to revisit later.</p></div>';
  return (
    '<section class="page studio-page conversation-room"><header class="chat-head">' +
    (project
      ? iconButton('project-open', project.id, 'Back to ' + project.name, 'left')
      : ofDocument(s, room.id)
        ? iconButton('go', 'documents', 'Back to documents', 'left')
        : iconButton('go', 'chats', 'Back to conversations', 'left')) +
    '<h1 title="' +
    e(room.title) +
    '">' +
    e(room.title) +
    '</h1>' +
    agentsButton(agents) +
    (made ? '' : folderMenu(folder, room.id)) +
    (ui.remote?.() ? iconButton('remote-open', '', 'Open the cloud computer', 'cloud') : '') +
    (ui.native ? iconButton('call-start', '', 'Start a voice call', 'phone') : '') +
    roomMenu(room) +
    '</header><div class="chat-thread" id="thread" role="log" aria-label="Messages">' +
    (thread(s, room, ui) || intro) +
    listCard(room, !!ui.openLists?.has(room.id)) +
    folderRunning(ui.folders?.processes ?? [], room.id) +
    (live
      ? liveControl(ownName(s, activeAgent), live)
      : busy
        ? writers
            .map(
              ({ key, agentId }) =>
                '<div class="msg is-agent is-start turn-live" aria-hidden="true" data-live="' +
                e(key) +
                '" hidden>' +
                face(findAgent(s, agentId), true) +
                '<div class="msg-head"><strong>' +
                e(ownName(s, agentId)) +
                '</strong></div><p class="live-thought"></p><div class="msg-body"></div><div class="live-files"></div></div>',
            )
            .join('') +
          '<div class="turn-wait" role="status">' +
          writers
            .map(
              ({ agentId }) => '<img class="speaking-art" src="' + agentFace(agentId) + '" alt="">',
            )
            .join('') +
          '<span class="sr-only">' +
          e(namesOf(writers.map(({ agentId }) => ownName(s, agentId)))) +
          (writers.length > 1 ? ' are' : ' is') +
          ' responding…</span><span class="turn-line" aria-hidden="true" data-waiting="' +
          e(room.id) +
          '"></span></div>' +
          (working ? folderLive(ownName(s, activeAgent), working, !!folder?.sandboxed) : '')
        : (loose
            ? folderChanges(
                folder,
                ui.folders?.diffsOf(room.id) ?? new Map(),
                !!ui.folders?.opened.has(room.id),
              )
            : '') +
          workCard(
            made,
            ui.work?.diffsOf(room.id) ?? new Map(),
            !!ui.work?.opened.has(room.id),
            ui.work?.reading(room.id),
          )) +
    copyNote(!!ui.work?.preparing(room.id), ui.work?.failed(room.id) ?? '') +
    (ui.asks?.(room.id) ?? '') +
    (room.team?.state === 'done' ? teamCard(s, room, teamOpened) : '') +
    (error && !busy ? replyError(error) : '') +
    (toShare ? shareCard(toShare.titles, toShare.messageId) : '') +
    (consent && folder?.folder
      ? folderConsentCard(folder.folder.name, companyOf(consent.provider))
      : '') +
    '</div><div class="to-latest"><button type="button" class="jx-button" data-action="to-latest" data-id="" aria-label="Go to the latest message" hidden>' +
    icon('arrow') +
    '</button></div>' +
    agents
      .flatMap((agent) => otherAssistant(agent.model?.provider ?? '') ?? [])
      .map(({ name }) => '<p class="hint outside-hint">' + e(onlyYourWords(name)) + '</p>')
      .join('') +
    (room.team?.state === 'done' ? '' : teamCard(s, room, teamOpened)) +
    queuedMessages(ui.queued?.(room.id) ?? [], busy) +
    composer({
      id: 'chat-compose',
      inputId: 'chat-input',
      value: ui.drafts.get(room.id) || '',
      placeholder: 'Message ' + speaker.name + '…',
      maxLength: 12000,
      model: modelLine(s, speaker.id),
      who: speakerControl(agents, speaker),
      members: room.agentIds,
      tray:
        (made ? '' : folderBadge(folder)) +
        (ui.autoChats?.has(room.id) ? autoBadge : '') +
        (ui.tray?.(room.id) ?? ''),
      ...(ui.native && !meetingOfRoom(s, room.id) ? { auto: !!ui.autoChats?.has(room.id) } : {}),
      folders: ui.native && !ofDocument(s, room.id),
      mic: ui.native ? micButton('chat:' + room.id) : '',
      busy,
      ...(ui.stoppable.has(room.id) ? { stop: 'reply-stop' } : {}),
    }) +
    '</section>'
  );
}

const autoBadge = `<div class="folder-badge">${icon('check')}<span>Auto-approve</span>${controlButton(
  {
    variant: 'icon',
    icon: icon('close'),
    attrs: {
      'data-action': 'auto-approve',
      'data-id': '',
      'aria-label': 'Turn off auto-approve in this chat',
      title: 'Turn off auto-approve',
    },
  },
)}</div>`;

export function inviteDialog(s: Workspace, room: Room) {
  const person = (a: Agent) =>
    avatar(a) +
    '<span class="row-body"><strong>' +
    e(a.name) +
    '</strong><span class="muted small">' +
    e(a.role) +
    '</span></span>';
  const members = peopleFor(s, room)
    .map(
      (a) =>
        '<div class="row invite-row">' +
        person(a) +
        btn('team-profile', 'Profile', {
          id: a.id,
          className: 'studio-text',
          aria: 'Profile of ' + a.name,
        }) +
        '</div>',
    )
    .join('');
  const eligible = s.agents.filter((a) => !room.agentIds.includes(a.id));
  return (
    '<div class="stack"><h3 class="invite-head">In this conversation</h3><div class="list">' +
    members +
    '</div></div>' +
    (eligible.length
      ? '<form id="invite-form" class="stack"><h3 class="invite-head">Invite</h3><div class="list">' +
        eligible
          .map(
            (a) =>
              '<label class="row invite-row">' +
              person(a) +
              '<input type="checkbox" name="agent" value="' +
              e(a.id) +
              '"></label>',
          )
          .join('') +
        '</div><div class="actions">' +
        button('invite-all', 'Invite everyone') +
        submit('Invite selected', 'primary') +
        '</div></form>'
      : empty('Every agent has already joined.'))
  );
}

const nameField = (label: string, name: string, value: string, max: number, required = true) =>
  field(label, input({ name, value, attrs: { maxlength: max, required, autocomplete: 'off' } }));

const dialogActions = (label: string) =>
  '<div class="actions">' + button('close', 'Cancel') + submit(label) + '</div>';

export function renameDialog(room: Room) {
  return (
    '<form id="thread-rename-form" class="stack" data-id="' +
    e(room.id) +
    '">' +
    nameField('Conversation name', 'title', room.title.slice(0, 180), 180) +
    dialogActions('Save') +
    '</form>'
  );
}

export function groupDialog(group?: RoomGroup) {
  return (
    '<form id="thread-group-form" class="stack" data-id="' +
    e(group?.id ?? '') +
    '">' +
    nameField('Group name', 'name', group?.name ?? '', 80) +
    dialogActions(group ? 'Save' : 'Create group') +
    '</form>'
  );
}

export function moveDialog(s: Workspace, room: Room) {
  return (
    '<form id="thread-move-form" class="stack" data-id="' +
    e(room.id) +
    '">' +
    selectField('Group', {
      name: 'groupId',
      value: room.groupId ?? '',
      options: [{ id: '', name: 'No group' }, ...(s.roomGroups ?? [])],
    }) +
    nameField('Or create a new group', 'name', '', 80, false) +
    dialogActions('Move') +
    '</form>'
  );
}

export function deleteRoomDialog(room: Room, lost = '') {
  return (
    '<p>“' +
    e(room.title.slice(0, 180)) +
    '” and its messages will be deleted. Tasks created from it are kept.</p>' +
    (lost ? '<p>' + e(lost) + '</p>' : '') +
    '<div class="actions">' +
    button('close', 'Cancel') +
    button('thread-confirm-delete', 'Delete', room.id, 'primary') +
    '</div>'
  );
}

export function deleteGroupDialog(s: Workspace, group: RoomGroup, lost = '') {
  const count = s.rooms.filter((room) => room.groupId === group.id).length;
  return (
    '<form id="thread-delete-group-form" class="stack" data-id="' +
    e(group.id) +
    '"><p>Delete the group “' +
    e(group.name) +
    '”?' +
    (count ? ' Its conversations are kept and become ungrouped.' : '') +
    '</p>' +
    (count
      ? '<label class="thread-check"><input type="checkbox" name="deleteRooms"><span>Also delete ' +
        (count === 1 ? 'the 1 conversation' : 'all ' + count + ' conversations') +
        ' in this group</span></label>' +
        (lost ? '<p>If you delete them: ' + e(lost) + '</p>' : '')
      : '') +
    dialogActions('Delete group') +
    '</form>'
  );
}
