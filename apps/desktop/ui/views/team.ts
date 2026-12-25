import { nextRun, agentWork, type Agent, type Workspace, ofDocument } from '@maxelle/core';
import { action as btn, escapeText as e, icon, type IconName } from '@maxelle/design-system';
import { modelLine } from '../model-line.js';
import type { Writer } from '../types.js';
import { capitalize, relativeTime } from '../relative-time.js';
import { agentArt, dateKey, prettyDate } from '../view-helpers.js';
import { plural } from './activity.js';
import { daysText } from './automations.js';
import { studioHead } from './shared.js';

const most = 5;

interface Live {
  busy?: ReadonlyMap<string, string>;
  writing?: ReadonlyMap<string, readonly Writer[]>;
  running?: ReadonlySet<string>;
  now?: Date;
}

function portrait(agent: Agent): string {
  return ['maxelle', 'mira', 'niko'].includes(agent.id)
    ? `<span class="crew-art"><img alt="" src="${agentArt(agent.id)}"></span>`
    : `<span class="crew-art crew-letter" aria-hidden="true"><b>${e(Array.from(agent.name)[0] ?? '')}</b></span>`;
}

function workOf(s: Workspace, agent: Agent, { busy, writing, running, now = new Date() }: Live) {
  const work = agentWork(s, agent.id);
  const today = dateKey(now);
  return {
    ...work,
    late: work.tasks.filter((task) => task.date && task.date < today).length,
    room: work.rooms.find(
      (room) =>
        busy?.get(room.id) === agent.id ||
        writing?.get(room.id)?.some(({ agentId }) => agentId === agent.id),
    ),
    job: work.automations.find((item) => running?.has(item.id)),
  };
}

function statusOf({ tasks, automations, late, room, job }: ReturnType<typeof workOf>): string {
  if (job || room) return 'Working';
  if (late) return plural(late, 'task') + ' overdue';
  if (tasks.length) return plural(tasks.length, 'task');
  const on = automations.filter((item) => item.enabled).length;
  return on ? plural(on, 'routine') : 'Free';
}

function row(
  action: string,
  id: string,
  glyph: IconName,
  title: string,
  about: string,
  when: string,
  state = '',
): string {
  return `<li><button type="button" class="crew-row" data-action="${action}" data-id="${e(id)}"${state}><span class="crew-glyph">${icon(glyph)}</span><span class="crew-copy"><strong>${e(title)}</strong><span>${e(about)}</span></span>${when ? `<span class="crew-when">${e(when)}</span>` : ''}</button></li>`;
}

/** Tasks and routines in one list, in the order they come up. */
function plate(work: ReturnType<typeof workOf>, now: Date): string {
  const today = dateKey(now);
  const items = [
    ...work.tasks.map((task) => {
      const late = Boolean(task.date) && task.date < today;
      const day = !task.date
        ? ''
        : task.date === today
          ? 'Today'
          : prettyDate(task.date, { month: 'short', day: 'numeric' });
      return {
        at: task.date ? new Date(`${task.date}T${task.time || '23:59'}`).getTime() : Infinity,
        html: row(
          'edit-task',
          task.id,
          'tasks',
          task.title,
          late ? 'Task, overdue' : 'Task',
          [day, task.time].filter(Boolean).join(', '),
          late ? ' data-late' : '',
        ),
      };
    }),
    ...work.automations.map((item) => {
      const next = nextRun(item, now);
      const live = item === work.job;
      return {
        at: live ? 0 : (next?.getTime() ?? Infinity),
        html: row(
          'automation-edit',
          item.id,
          'automations',
          item.title,
          `${daysText(item.days)} at ${item.time}`,
          live ? 'Running now' : next ? capitalize(relativeTime(next.toISOString(), now)) : 'Off',
          live ? ' data-live' : '',
        ),
      };
    }),
  ].sort((a, b) => (a.at === b.at ? 0 : a.at - b.at));
  return items.map((item) => item.html).join('');
}

function agentPanel(s: Workspace, agent: Agent, live: Live, now: Date): string {
  const work = workOf(s, agent, live);
  const list = plate(work, now);
  const talks = work.rooms.filter((room) => !ofDocument(s, room.id));
  const rooms = talks.slice(0, most).map((room) => {
    const writing = room === work.room;
    const last = room.messages.at(-1)?.createdAt ?? room.createdAt;
    return `<li><button type="button" class="crew-room" data-action="room" data-id="${e(room.id)}"${writing ? ' data-live' : ''}><strong>${e(room.title)}</strong><span>${writing ? 'Writing now' : e(capitalize(relativeTime(last, now)))}</span></button></li>`;
  });
  return `<article class="crew-panel" data-key="crew:${e(agent.id)}" aria-labelledby="crew-name">
    <header><div class="crew-about"><h2 id="crew-name">${e(agent.name)}</h2><p>${e(agent.instructions || agent.role)}</p><p class="crew-model">${e((agent.model ? '' : 'Default model: ') + modelLine(s, agent.id))}</p></div>
      <div class="crew-actions">${btn('start-with', 'Talk', { id: agent.id, className: 'studio-secondary', pictogram: 'chats' })}${btn('edit-agent', 'Edit', { id: agent.id, className: 'studio-secondary', pictogram: 'edit', aria: 'Edit ' + agent.name })}</div></header>
    <div class="crew-grid"><section aria-labelledby="crew-work"><h3 id="crew-work">Working on</h3>${
      list
        ? `<ul>${list}</ul>`
        : `<p class="crew-none">Nothing yet. A task happens once, a routine comes back on its own.</p>`
    }<div class="crew-add">${btn('assign-task', 'Give a task', { id: agent.id, className: 'crew-plus', pictogram: 'plus' })}${btn('assign-routine', 'Add a routine', { id: agent.id, className: 'crew-plus', pictogram: 'plus' })}</div></section>
    <section aria-labelledby="crew-rooms"><h3 id="crew-rooms">Conversations</h3>${
      rooms.length
        ? `<ul>${rooms.join('')}</ul>${talks.length > most ? btn('go', `All ${talks.length} conversations`, { id: 'chats', className: 'crew-plus' }) : ''}`
        : `<p class="crew-none">You have not talked yet.</p>`
    }</section></div></article>`;
}

/** Who is on the team, and what the chosen agent is on. */
export function teamView(s: Workspace, chosen = '', live: Live = {}): string {
  const now = live.now ?? new Date();
  const shown = s.agents.find((agent) => agent.id === chosen) ?? s.agents[0];
  const cast = s.agents.map((agent) => {
    const work = workOf(s, agent, { ...live, now });
    return `<li><button type="button" class="crew-pick" data-action="team-show" data-id="${e(agent.id)}" aria-pressed="${agent === shown}"${work.job || work.room ? ' data-live' : ''}>${portrait(agent)}<strong>${e(agent.name)}</strong><span class="crew-role">${e(agent.role)}</span><span class="crew-status"${work.late ? ' data-late' : ''}>${e(statusOf(work))}</span></button></li>`;
  });
  return (
    '<section class="page studio-page crew-page">' +
    studioHead(
      'Team',
      `<div class="head-actions">${
        s.agents.length > 1
          ? btn('start-with', 'Talk to everyone', { id: 'all', className: 'studio-secondary' })
          : ''
      }${btn('new-agent', 'New agent', { className: 'studio-cta', pictogram: 'plus' })}</div>`,
    ) +
    `<ul class="crew-cast" aria-label="Agents">${cast.join('')}</ul>` +
    (shown ? agentPanel(s, shown, live, now) : '') +
    '</section>'
  );
}
