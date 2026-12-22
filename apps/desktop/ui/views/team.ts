import { nextRun, agentWork, type Agent, type Workspace } from '@maxelle/core';
import { action as btn, escapeText as e } from '@maxelle/design-system';
import { relativeTime } from '../relative-time.js';
import { dateKey, prettyDate } from '../view-helpers.js';
import { daysText } from './automations.js';
import { face, studioHead } from './shared.js';

const most = 4;

function column(title: string, rows: string[], empty: string, more = ''): string {
  return `<section class="crew-column"><h3>${title}${rows.length ? `<span>${rows.length}</span>` : ''}</h3>${
    rows.length
      ? `<ul>${rows.slice(0, most).join('')}</ul>${rows.length > most ? more : ''}`
      : `<p>${empty}</p>`
  }</section>`;
}
const row = (action: string, id: string, title: string, about: string) =>
  `<li><button type="button" class="crew-row" data-action="${action}" data-id="${e(id)}"><strong>${e(title)}</strong>${about ? `<span>${e(about)}</span>` : ''}</button></li>`;

function agentSection(
  s: Workspace,
  agent: Agent,
  busy: ReadonlyMap<string, string>,
  running: ReadonlySet<string>,
  now: Date,
): string {
  const { tasks, automations, rooms } = agentWork(s, agent.id);
  const today = dateKey(now);
  const late = tasks.filter((task) => task.date && task.date < today).length;
  const room = rooms.find((item) => busy.get(item.id) === agent.id);
  const job = automations.find((item) => running.has(item.id));
  const status = job
    ? 'Working on ' + job.title
    : room
      ? 'Writing in ' + room.title
      : late
        ? late + (late === 1 ? ' task is overdue' : ' tasks are overdue')
        : tasks.length || automations.some((item) => item.enabled)
          ? 'On duty'
          : 'Free';
  const more = (page: string, label: string) =>
    btn('go', label, { id: page, className: 'text-button' });
  return `<article class="crew" data-key="crew:${e(agent.id)}" aria-label="${e(agent.name)}">
    <h2 class="sr-only">${e(agent.name)}</h2>
    <header><button type="button" class="crew-who" data-action="team-profile" data-id="${e(agent.id)}">${face(agent)}<span class="sr-only">About </span><span><strong>${e(agent.name)}</strong><small>${e(agent.role)}</small></span></button>
      <span class="crew-status"${job || room ? ' data-active' : ''}><i aria-hidden="true"></i>${e(status)}</span>
      <div class="crew-actions">${btn('start-with', 'Talk', { id: agent.id, className: 'soft' })}${btn('assign-task', 'Give a task', { id: agent.id, className: 'soft' })}</div></header>
    <div class="crew-work">${column(
      'Tasks',
      tasks.map((task) =>
        row(
          'edit-task',
          task.id,
          task.title,
          [
            task.date
              ? task.date === today
                ? 'Today'
                : prettyDate(task.date, { month: 'short', day: 'numeric' })
              : '',
            task.time,
          ]
            .filter(Boolean)
            .join(', '),
        ),
      ),
      'Nothing assigned.',
      more('tasks', 'All tasks'),
    )}${column(
      'Routines',
      automations.map((item) => {
        const next = nextRun(item, now);
        return row(
          'automation-edit',
          item.id,
          item.title,
          `${daysText(item.days)} at ${item.time}, ${next ? 'next ' + relativeTime(next.toISOString(), now) : 'off'}`,
        );
      }),
      'No routines yet.',
      more('automations', 'All automations'),
    )}${column(
      'Conversations',
      rooms.map((item) =>
        row(
          'room',
          item.id,
          item.title,
          relativeTime(item.messages.at(-1)?.createdAt ?? item.createdAt, now),
        ),
      ),
      'No conversations yet.',
      more('chats', 'All conversations'),
    )}</div></article>`;
}

/** Who is on the team and what each of them is on. */
export function teamView(
  s: Workspace,
  {
    busy = new Map<string, string>(),
    running = new Set<string>(),
    now = new Date(),
  }: {
    busy?: ReadonlyMap<string, string>;
    running?: ReadonlySet<string>;
    now?: Date;
  } = {},
): string {
  return (
    '<section class="page studio-page crew-page">' +
    studioHead(
      'Team',
      btn('new-agent', 'New agent', { className: 'studio-cta', pictogram: 'plus' }),
    ) +
    '<p class="page-lead">Your agents and what each of them is working on.</p>' +
    s.agents.map((agent) => agentSection(s, agent, busy, running, now)).join('') +
    (s.agents.length > 1
      ? `<div class="crew-all">${btn('start-with', 'Talk to the whole team', { id: 'all', className: 'soft', pictogram: 'team' })}</div>`
      : '') +
    '</section>'
  );
}
