import type { Agent, MessageStep, Room, Workspace } from '@maxelle/core';
import type { UIState } from '../types.js';
import {
  escapeText as e,
  icon,
  action as btn,
  button as controlButton,
  select,
} from '@maxelle/design-system';
import { agentArt, avatar, dateKey, prettyDate, shiftDay } from '../view-helpers.js';
import { button, submit, findAgent, face, studioHead } from './shared.js';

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

function quickStart(s: Workspace) {
  const members = s.agents
    .map(
      (a) =>
        '<button type="button" class="studio-person" data-action="start-with" data-id="' +
        e(a.id) +
        '">' +
        face(a, true) +
        '<span><strong>' +
        e(a.name) +
        '</strong><small>' +
        e(a.role) +
        '</small></span>' +
        icon('right') +
        '</button>',
    )
    .join('');
  return (
    '<aside class="studio-aside"><h2>Start with</h2><div class="studio-roster">' +
    members +
    '</div>' +
    (s.agents.length > 1
      ? btn('start-with', 'Talk to the team', {
          id: 'all',
          className: 'studio-secondary',
          pictogram: 'team',
        })
      : '') +
    '</aside>'
  );
}

export function roomList(s: Workspace) {
  const rooms = s.rooms
    .map((room) => {
      const last = room.messages.at(-1);
      return { room, last, instant: last?.createdAt || room.createdAt };
    })
    .sort((a, b) => Date.parse(b.instant) - Date.parse(a.instant));
  const groups = new Map<string, typeof rooms>();
  for (const entry of rooms) {
    const key = dateKey(new Date(entry.instant));
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  const lines = Array.from(
    groups,
    ([key, records]) =>
      '<section class="log-group"><h2>' +
      e(dateGroup(key)) +
      '</h2>' +
      records
        .map(({ room, last, instant }) => {
          const members = peopleFor(s, room);
          const author = last?.role === 'user' ? 'You' : findAgent(s, last?.agentId ?? '')?.name;
          const names = members.map((a) => a.name).join(' · ');
          const preview = last
            ? ((author ? author + ': ' : '') + last.text).replace(/\s+/gu, ' ').slice(0, 240)
            : 'No messages yet';
          return (
            '<button type="button" class="log-entry" data-action="room" data-id="' +
            e(room.id) +
            '">' +
            faceStack(members) +
            '<span class="log-copy"><strong>' +
            e(room.title) +
            '</strong><small>' +
            e(names) +
            '</small><span>' +
            e(preview) +
            '</span></span>' +
            '<time datetime="' +
            e(instant) +
            '">' +
            e(timeOf(instant)) +
            '</time>' +
            icon('right') +
            '</button>'
          );
        })
        .join('') +
      '</section>',
  ).join('');
  const first =
    '<article class="studio-empty conversation-empty"><div class="empty-art" aria-hidden="true"><img src="' +
    agentArt('maxelle') +
    '" alt=""><img src="' +
    agentArt('mira') +
    '" alt=""></div>' +
    '<h2>Where should we start?</h2><p>Open a conversation with one agent or bring the whole team into the room.</p>' +
    btn('start-with', 'Start with Maxelle', {
      id: 'maxelle',
      className: 'studio-secondary',
      pictogram: 'chats',
    }) +
    '</article>';
  return (
    '<section class="page studio-page log-page">' +
    studioHead(
      'Conversations',
      btn('go', 'New conversation', { id: 'team', className: 'studio-cta', pictogram: 'plus' }),
    ) +
    '<div class="studio-split"><div class="log-list">' +
    (lines || first) +
    '</div>' +
    quickStart(s) +
    '</div></section>'
  );
}

function stepStrip(steps: readonly MessageStep[] | undefined) {
  if (!steps?.length) return '';
  const items = steps
    .map(
      (item) =>
        '<details class="turn-step"><summary>' +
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

export function roomView(s: Workspace, room: Room, ui: UIState) {
  const agents = peopleFor(s, room);
  const speaker = agents.find((a) => a.id === ui.speaker) || agents[0];
  const busy = ui.busy.has(room.id);
  const error = ui.errors.get(room.id);
  const activeAgent = ui.busy.get(room.id) ?? speaker.id;
  let previousDate = '';
  const messages = room.messages
    .map((m) => {
      const assistant = m.role === 'assistant';
      const agent = findAgent(s, m.agentId);
      const name = assistant ? agent?.name || 'Agent' : s.profile.name;
      const saved = s.tasks.some(
        (t) => t.source?.roomId === room.id && t.source?.messageId === m.id,
      );
      const day = dateKey(new Date(m.createdAt));
      const separator =
        day !== previousDate
          ? '<div class="room-date"><span>' + e(dateGroup(day)) + '</span></div>'
          : '';
      previousDate = day;
      const pict = assistant
        ? face(agent, true)
        : '<span class="room-user-mark" aria-hidden="true">' +
          e(Array.from(name || 'Y')[0]) +
          '</span>';
      return (
        separator +
        '<article class="chat-turn ' +
        (assistant ? 'agent-turn' : 'self-turn') +
        '">' +
        pict +
        '<div class="turn-content"><div class="turn-line"><strong>' +
        e(name) +
        '</strong><time datetime="' +
        e(m.createdAt) +
        '">' +
        e(timeOf(m.createdAt)) +
        '</time></div>' +
        '<p class="turn-text">' +
        e(m.text) +
        '</p>' +
        stepStrip(m.steps) +
        btn('extract-task', saved ? 'View task' : 'Create task', {
          id: m.id,
          className: 'turn-task',
          pictogram: saved ? 'check' : 'plus',
        }) +
        '</div></article>'
      );
    })
    .join('');
  const intro =
    '<div class="room-silence">' +
    faceStack(agents) +
    '<h2>What’s on your mind?</h2><p>Send a message to ' +
    e(speaker.name) +
    ' or save a note to revisit later.</p></div>';
  const presence = agents
    .map(
      (a) =>
        '<button type="button" class="room-person" data-action="team-profile" data-id="' +
        e(a.id) +
        '" aria-label="View ' +
        e(a.name) +
        '’s profile">' +
        face(a, true) +
        '<span>' +
        e(a.name) +
        '</span></button>',
    )
    .join('');
  return (
    '<section class="page studio-page conversation-room"><div class="studio-back">' +
    btn('go', 'Conversations', { id: 'chats', className: 'studio-text', pictogram: 'left' }) +
    '</div>' +
    studioHead(
      room.title,
      btn('invite', 'Invite agents', { className: 'studio-secondary', pictogram: 'plus' }),
    ) +
    '<div class="room-people" aria-label="Participants">' +
    presence +
    '</div><div class="room-track" id="thread" role="log" aria-label="Messages">' +
    (messages || intro) +
    (busy
      ? '<div class="turn-wait" role="status"><img class="speaking-art" src="' +
        agentArt(activeAgent) +
        '" alt="">' +
        e(ownName(s, activeAgent)) +
        ' is responding…' +
        (ui.tools?.has(room.id) ? ' Connected tools: ' + e(ui.tools.get(room.id)) : '') +
        '</div>'
      : '') +
    '</div>' +
    (error
      ? '<div class="notice" role="status"><span>' +
        e(error) +
        '</span>' +
        button('retry', 'Retry', '', 'studio-text') +
        '</div>'
      : '') +
    '<form id="chat-compose" class="room-composer"><label class="sr-only" for="chat-input">Message</label><textarea id="chat-input" name="text" rows="2" maxlength="12000" required placeholder="Message ' +
    e(speaker.name) +
    '…">' +
    e(ui.drafts.get(room.id) || '') +
    '</textarea><div class="room-controls">' +
    '<label class="room-address">' +
    face(speaker, true) +
    '<span class="room-caption">Reply from</span>' +
    select({
      name: 'speaker',
      options: agents,
      value: speaker.id,
      attrs: { 'aria-label': 'Replying agent' },
    }) +
    '</label><div class="room-actions">' +
    (ui.native ? btn('voice-open', 'Dictate', { className: 'studio-text' }) : '') +
    btn('keep-note', 'Save note', { className: 'studio-text' }) +
    controlButton({
      type: 'submit',
      label: 'Send',
      variant: 'primary',
      icon: icon('send'),
      className: 'studio-cta',
      disabled: busy,
    }) +
    '</div></div></form></section>'
  );
}

export function inviteDialog(s: Workspace, room: Room) {
  const eligible = s.agents.filter((a) => !room.agentIds.includes(a.id));
  return eligible.length
    ? '<form id="invite-form" class="stack"><div class="list">' +
        eligible
          .map(
            (a) =>
              '<label class="row invite-row">' +
              avatar(a) +
              '<span class="row-body"><strong>' +
              e(a.name) +
              '</strong><span class="muted small">' +
              e(a.role) +
              '</span></span><input type="checkbox" name="agent" value="' +
              e(a.id) +
              '"></label>',
          )
          .join('') +
        '</div><div class="actions">' +
        button('invite-all', 'Invite everyone') +
        '' +
        submit('Invite selected', 'primary') +
        '</div></form>'
    : empty('Every agent has already joined.');
}
