import type { Agent, Workspace } from '@maxelle/core';
import { escapeText as e, icon, menu } from '@maxelle/design-system';
import { agentArt, dateKey } from './view-helpers.js';
import { composer } from './composer.js';
import { modelLine } from './model-line.js';
import { micButton } from './views/mic.js';

function artId(agent: Agent): string | undefined {
  return [agent.id, agent.name.toLowerCase()].find((id) =>
    ['maxelle', 'mira', 'niko'].includes(id),
  );
}

function letter(agent: Agent): string {
  const initial = Array.from(agent.name.trim())[0] || 'A';
  return `<span aria-hidden="true" class="letter-portrait">${e(initial.toLocaleUpperCase('en-US'))}</span>`;
}

function piece(agent: Agent): string {
  const art = artId(agent);
  if (!art) return `<span class="art-piece">${letter(agent)}</span>`;
  return `<span class="art-piece"><img src="${agentArt(art)}" alt="" draggable="false"></span>`;
}

function face(agent: Agent | undefined): string {
  if (!agent) return icon('team');
  const art = artId(agent);
  return art ? `<img src="${agentArt(art)}" alt="">` : letter(agent);
}

function recipient(agents: Agent[], selected: Agent | undefined): string {
  const choices = [...agents, { id: 'all', name: 'Whole team' }];
  return menu({
    label: selected?.name ?? 'Whole team',
    icon: face(selected),
    className: 'team-target',
    attrs: { id: 'home-recipient', title: 'Who to talk to' },
    items: [
      ...choices.map(({ id, name }) => ({
        label: name,
        action: 'select-agent',
        id,
        checked: id === (selected?.id ?? 'all'),
      })),
      ...(selected
        ? [{ label: `About ${selected.name}`, action: 'team-profile', id: selected.id }]
        : []),
      { label: 'New agent…', action: 'new-agent' },
    ],
  });
}

/** The next thing still ahead today with a time, as one short line. */
export function nextToday(state: Workspace, now = new Date()): string {
  const today = dateKey(now);
  const clock = now.toTimeString().slice(0, 5);
  const ahead = [
    ...state.events.filter((ev) => ev.date === today && (ev.end || ev.start) >= clock),
    ...state.tasks
      .filter((t) => !t.done && t.date === today && t.time && t.time >= clock)
      .map((t) => ({ title: t.title, start: t.time })),
  ].sort((a, b) => a.start.localeCompare(b.start))[0];
  return ahead ? `Next: ${ahead.title}, ${ahead.start}` : '';
}

const waitingLink = (text: string) =>
  text
    ? `<button type="button" class="team-waiting" data-key="waiting" data-action="go" data-id="activity"><i aria-hidden="true"></i><span>${e(text)}</span>${icon('arrow')}</button>`
    : '';

const nextLink = (text: string) =>
  text
    ? `<button type="button" class="jx-button jx-button--ghost home-next" data-action="go" data-id="calendar"><span>${e(text)}</span></button>`
    : '';

export function homeView(
  state: Workspace,
  selectedId: string,
  waiting = '',
  dictation = false,
): string {
  const agents = state.agents;
  const selected = agents.find((a) => a.id === selectedId);
  const shown = selected ? [selected] : agents.slice(0, 3);
  return `<div class="team-workspace">
      <h1>Who are we talking to?</h1>
      <div class="home-art" aria-hidden="true"><div class="art-body">${shown.map(piece).join('')}</div></div>
      ${composer({
        id: 'home-compose',
        className: 'team-composer',
        mic: dictation ? micButton('home') : '',
        placeholder: selected ? `Message ${selected.name}…` : 'Message your team…',
        maxLength: 16000,
        model: modelLine(state),
        who: recipient(agents, selected),
        members: selected ? [selected.id] : agents.map((a) => a.id),
      })}
      <div class="team-below">${waitingLink(waiting)}${nextLink(nextToday(state))}</div>
    </div>`;
}
