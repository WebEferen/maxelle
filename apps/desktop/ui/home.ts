import type { Agent, Workspace } from '@maxelle/core';
import { button, escapeText as e, icon, menu } from '@maxelle/design-system';
import { agentArt, dateKey, prettyDate } from './view-helpers.js';
import { micButton } from './views/mic.js';

type AgendaRow = {
  id: string;
  title: string;
  date: string;
  time: string;
  owner?: string;
  command: 'edit-task' | 'edit-event';
};

type PlannerSection = {
  name: string;
  page: 'calendar' | 'tasks';
  glyph: 'calendar' | 'tasks';
  list: AgendaRow[];
  today: string;
  empty: string;
  add: 'new-event' | 'new-task';
  addLabel: string;
};

function portrait(agent: Agent, className: string): string {
  const known = [agent.id, agent.name.toLowerCase()].find((id) =>
    ['maxelle', 'mira', 'niko'].includes(id),
  );
  if (known) return `<img class="${className}" src="${agentArt(known)}" alt="" draggable="false">`;
  const initial = Array.from((agent?.name || 'A').trim())[0] || 'A';
  return `<span aria-hidden="true" class="${className} letter-portrait">${e(initial.toLocaleUpperCase('en-US'))}</span>`;
}

function artwork(selected: Agent | undefined, agents: Agent[]): string {
  if (selected)
    return `<div class="team-art" aria-hidden="true">${portrait(selected, 'team-sculpture')}</div>`;
  return `<div class="team-art team-ensemble" aria-hidden="true">${agents
    .slice(0, 3)
    .map((a) => portrait(a, 'team-sculpture'))
    .join('')}</div>`;
}

function recipientMenu(agents: Agent[], target: string, targetName: string): string {
  const choices = [{ id: 'all', name: 'Whole team' }, ...agents];
  return menu({
    label: targetName,
    icon: icon('user'),
    className: 'team-target',
    items: choices.map(({ id, name }) => ({
      label: name,
      action: 'select-agent',
      id,
      checked: id === target,
    })),
  });
}

function roster(agents: Agent[], target: string): string {
  const rows = agents
    .map(
      (a) => `<li class="team-member${a.id === target ? ' is-selected' : ''}">
    <button class="team-member-select" type="button" data-action="select-agent" data-id="${e(a.id)}" aria-label="Talk to ${e(a.name)}" aria-pressed="${a.id === target}">
      ${portrait(a, 'team-avatar')}<span><strong>${e(a.name)}</strong><small>${e(a.role || 'Personal agent')}</small></span></button>
    <button type="button" data-action="team-profile" data-id="${e(a.id)}" class="jx-button jx-button--icon team-profile" aria-label="View ${e(a.name)}’s profile" title="View profile">${icon('right')}</button></li>`,
    )
    .join('');
  return `<section class="team-roster" aria-label="Your agents"><header class="team-section-head"><h2>Your agents</h2><button class="jx-button jx-button--ghost team-add" type="button" data-action="new-agent" aria-label="Add agent">${icon('plus')} Add</button></header>
    ${rows ? `<ul>${rows}</ul>` : '<p class="team-empty">Add an agent to start your team.</p>'}
    </section>`;
}

function planner({ name, page, glyph, list, today, empty, add, addLabel }: PlannerSection): string {
  const rows = list
    .slice(0, 2)
    .map((item) => {
      const day =
        item.date === today
          ? 'Today'
          : item.date
            ? prettyDate(item.date, { month: 'short', day: 'numeric' })
            : '';
      const detail =
        [day, item.time, !item.date && item.owner].filter(Boolean).join(' · ') || 'No due date';
      return `<li><button class="team-agenda-row" type="button" data-action="${item.command}" data-id="${e(item.id)}"><span><strong>${e(item.title)}</strong><small>${e(detail)}</small></span>${icon('right')}</button></li>`;
    })
    .join('');
  return `<section class="team-planner"><header class="team-section-head"><h2><button type="button" data-action="go" data-id="${page}" aria-label="Open ${name}">${icon(glyph)}<span>${name}</span>${icon('arrow')}</button></h2></header>
    ${rows ? `<ul>${rows}</ul>` : `<div class="team-planner-empty"><p>${empty}</p><button type="button" data-action="${add}">${icon('plus')}${addLabel}</button></div>`}</section>`;
}

const waitingLink = (text: string) =>
  text
    ? `<button type="button" class="team-waiting" data-key="waiting" data-action="go" data-id="activity"><i aria-hidden="true"></i><span>${e(text)}</span>${icon('arrow')}</button>`
    : '';

export function homeView(
  state: Workspace,
  selectedId: string,
  waiting = '',
  dictation = false,
): string {
  const agents = state.agents;
  const selected = agents.find((a) => a.id === selectedId);
  const target = selected?.id || 'all';
  const name = selected?.name || 'Whole team';
  const today = dateKey();
  const tasks = state.tasks
    .filter((t) => !t.done)
    .map<AgendaRow>((t) => ({
      ...t,
      command: 'edit-task',
      owner: agents.find((a) => t.agentId === a.id)?.name,
    }));
  const events = state.events
    .filter((ev) => ev.date >= today)
    .map<AgendaRow>((ev) => ({ ...ev, time: ev.start, command: 'edit-event' }));
  const calendar = [...events, ...tasks.filter((t) => t.date)].sort(
    (a, b) => a.date.localeCompare(b.date) || (a.time || '23:59').localeCompare(b.time || '23:59'),
  );
  return `<div class="team-workspace"><section class="team-studio" aria-label="Start a conversation">
      <h1>Who are we talking to?</h1><div class="team-studio-light" aria-hidden="true"></div>${artwork(selected, agents)}
      <form class="team-composer" id="home-compose"><textarea name="text" rows="1" maxlength="16000" aria-label="Message" placeholder="${e(selected ? `Message ${name}…` : 'Message your team…')}"></textarea><div class="team-compose-controls">${recipientMenu(agents, target, name)}${dictation ? micButton('home') : ''}${button({ label: 'Chat', icon: icon('chats'), variant: 'primary', type: 'submit', className: 'team-chat' })}</div></form>${waitingLink(waiting)}
    </section>${roster(agents, target)}
    <div class="team-plans">${planner({ name: 'Calendar', page: 'calendar', glyph: 'calendar', list: calendar, today, empty: 'No upcoming dates.', add: 'new-event', addLabel: 'Add event' })}${planner({ name: 'To-do', page: 'tasks', glyph: 'tasks', list: tasks.filter((t) => !t.date), today, empty: 'No undated tasks.', add: 'new-task', addLabel: 'Add task' })}</div></div>`;
}
