import {
  assistantOf,
  auditKinds,
  type AssistantAction,
  type AuditEntry,
  type Workspace,
} from '@maxelle/core';
import { escapeText as e, icon, titleBlock, type IconName } from '@maxelle/design-system';
import { dateKey, prettyDate, shiftDay } from '../view-helpers.js';
import { act, plural } from './activity.js';

export const logFilters = ['all', ...auditKinds] as const;
export type LogFilter = (typeof logFilters)[number];
const filterNames: Record<LogFilter, string> = {
  all: 'All',
  file: 'Files',
  action: 'Actions',
  change: 'Changes',
  answer: 'Your answers',
};
const glyphs: Record<AuditEntry['kind'], IconName> = {
  file: 'note',
  action: 'mcp',
  change: 'edit',
  answer: 'user',
};
export const logPage = 100;

/** What Maxelle does on its own is kept with the routines. Here it joins the rest. */
const own = ({ id, at, kind, title, reason, data }: AssistantAction): AuditEntry => ({
  id,
  at,
  kind: kind === 'moved' ? 'change' : 'action',
  agentId: 'maxelle',
  text: title,
  detail: [reason, ...(data.length ? ['Used: ' + data.join(', ')] : [])].join('\n'),
  roomId: '',
});
export const logOf = (state: Workspace): AuditEntry[] =>
  [...(state.audit ?? []), ...assistantOf(state).actions.map(own)]
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => b.entry.at.localeCompare(a.entry.at) || b.index - a.index)
    .map(({ entry }) => entry);

function row(state: Workspace, entry: AuditEntry): string {
  const room = state.rooms.find((item) => item.id === entry.roomId);
  const agent = state.agents.find((item) => item.id === entry.agentId)?.name ?? 'Removed agent';
  const time = new Date(entry.at).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  });
  const [first = '', ...rest] = entry.detail.split('\n');
  const short = !rest.length && first.length <= 140;
  return (
    `<li class="log-row" data-key="log:${e(entry.id)}"><span class="log-glyph">${icon(glyphs[entry.kind])}</span><div class="log-text">` +
    `<p><strong>${e(entry.text)}</strong>${entry.failed ? '<span class="fact-flag">Failed</span>' : ''}</p>` +
    `<p class="log-about"><time datetime="${e(entry.at)}">${time}</time><span>${e(agent)}</span>${
      room
        ? `<button type="button" class="log-room" data-action="assist-open-room" data-id="${e(room.id)}">${e(room.title)}</button>`
        : entry.roomId
          ? '<span>Deleted conversation</span>'
          : ''
    }</p>` +
    (!entry.detail
      ? ''
      : short
        ? `<p class="log-detail">${e(entry.detail)}</p>`
        : `<details class="log-more"><summary>Details${icon('right')}</summary><pre tabindex="0">${e(entry.detail)}</pre></details>`) +
    '</div></li>'
  );
}

export function logView(
  state: Workspace,
  filter: LogFilter,
  limit = logPage,
  now = new Date(),
): string {
  const all = logOf(state);
  const wanted = all.filter((entry) => filter === 'all' || entry.kind === filter);
  const today = dateKey(now);
  const days = new Map<string, AuditEntry[]>();
  for (const entry of wanted.slice(0, limit)) {
    const day = dateKey(new Date(entry.at));
    days.set(day, [...(days.get(day) ?? []), entry]);
  }
  const name = (day: string) =>
    day === today ? 'Today' : day === shiftDay(today, -1) ? 'Yesterday' : prettyDate(day);
  return (
    '<section class="page studio-page log-page" data-key="page:log">' +
    titleBlock(
      'What agents did',
      '',
      '<div class="head-actions">' +
        act('assist-back', 'Activity', { variant: 'ghost', pictogram: 'left' }) +
        (all.length ? act('assist-log-clear', 'Clear', { variant: 'ghost' }) : '') +
        '</div>',
    ) +
    '<p class="page-lead">Every file, tool, change and permission, with the time and the agent. It stays on this computer, also after you delete a conversation.</p>' +
    '<div class="filters" role="group" aria-label="Filter the log">' +
    logFilters
      .map((entry) =>
        act('assist-log-filter', filterNames[entry], {
          id: entry,
          variant: 'ghost',
          className: 'choice',
          attrs: { 'aria-pressed': String(entry === filter) },
        }),
      )
      .join('') +
    `</div><p class="sr-only">${plural(wanted.length, 'record')}</p>` +
    [...days]
      .map(
        ([day, entries]) =>
          `<section class="log-day"><h2>${e(name(day))}</h2><ol>${entries.map((entry) => row(state, entry)).join('')}</ol></section>`,
      )
      .join('') +
    (wanted.length > limit ? act('assist-log-more', 'Show earlier') : '') +
    (wanted.length
      ? ''
      : '<div class="for-calm"><h3>Nothing here yet</h3><p>When an agent makes a file, uses a tool or changes something, it shows up here.</p></div>') +
    '</section>'
  );
}
