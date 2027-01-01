import { outsideEvents, type Agent, type Workspace } from '@maxelle/core';
import { escapeText as e, menu } from '@maxelle/design-system';
import { agentArt, agentFace, dateKey } from './view-helpers.js';
import { composer } from './composer.js';
import { modelLine } from './model-line.js';
import { micButton } from './views/mic.js';

const piece = ({ id }: Agent) =>
  `<span class="art-piece"><img src="${agentArt(id)}" alt="" draggable="false"></span>`;

const face = ({ id }: Agent) => `<img src="${agentFace(id)}" alt="">`;

function recipient(agents: Agent[], selected: Agent): string {
  return menu({
    label: selected.name,
    icon: face(selected),
    className: 'team-target',
    attrs: {
      id: 'home-recipient',
      title: 'Who to talk to',
      'aria-label': `Who to talk to: ${selected.name}`,
    },
    items: [
      ...agents.map(({ id, name }) => ({
        label: name,
        action: 'select-agent',
        id,
        checked: id === selected.id,
      })),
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
    ...outsideEvents(state, today).filter((ev) => !ev.allDay && ev.end >= clock),
    ...state.tasks
      .filter((t) => !t.done && t.date === today && t.time && t.time >= clock)
      .map((t) => ({ title: t.title, start: t.time })),
  ].sort((a, b) => a.start.localeCompare(b.start))[0];
  return ahead ? `Next: ${ahead.title}, ${ahead.start}` : '';
}

const nextLink = (text: string) =>
  text
    ? `<button type="button" class="jx-button jx-button--ghost home-next" data-action="go" data-id="calendar"><span>${e(text)}</span></button>`
    : '';

export function homeView(
  state: Workspace,
  selectedId: string,
  note = '',
  dictation = false,
  tray = '',
): string {
  const agents = state.agents;
  const selected = agents.find((a) => a.id === selectedId) ?? agents[0];
  return `<div class="team-workspace">
      <h1>What can we do today?</h1>
      <div class="home-art"><div class="art-body" aria-hidden="true">${piece(selected)}</div><button type="button" class="home-about" data-action="team-profile" data-id="${e(selected.id)}" aria-label="About ${e(selected.name)}" title="About ${e(selected.name)}"></button>${note}</div>
      ${composer({
        id: 'home-compose',
        className: 'team-composer',
        mic: dictation ? micButton('home') : '',
        placeholder: `Message ${selected.name}…`,
        maxLength: 16000,
        model: modelLine(state, selected.id),
        who: recipient(agents, selected),
        members: [selected.id],
        tray,
      })}
      <div class="team-below">${nextLink(nextToday(state))}</div>
    </div>`;
}
