import { agendaForDay, type CalendarEvent, type Task, type Workspace } from '@maxelle/core';
import type { TaskScope } from '../types.js';
import { evidencePanel } from '../issue-automation.js';
import {
  escapeText as e,
  icon,
  action as btn,
  button as controlButton,
  selectField,
  input,
  field,
} from '@maxelle/design-system';
import { dateKey, localDate, shiftDay, prettyDate, instantInput } from '../view-helpers.js';
import { button, submit, findAgent, face, studioHead } from './shared.js';

export function tasksView(s: Workspace, scope: TaskScope) {
  const today = dateKey();
  const fresh = s.tasks.filter((t) => scope === 'all' || (scope === 'done' ? t.done : !t.done));
  const bucket = (t: Task) =>
    t.done
      ? 'Completed'
      : !t.date
        ? 'Unscheduled'
        : t.date < today
          ? 'Overdue'
          : t.date === today
            ? 'Today'
            : 'Upcoming';
  const groups =
    scope === 'done'
      ? ['Completed']
      : scope === 'all'
        ? ['Overdue', 'Today', 'Upcoming', 'Unscheduled', 'Completed']
        : ['Overdue', 'Today', 'Upcoming', 'Unscheduled'];
  const content = groups
    .map((label) => {
      const records = fresh
        .filter((t) => bucket(t) === label)
        .sort(
          (a, b) =>
            (a.date || '').localeCompare(b.date || '') ||
            (a.time || '').localeCompare(b.time || ''),
        );
      if (!records.length) return '';
      return (
        '<section class="work-group"><h2>' +
        e(label) +
        '<span>' +
        records.length +
        '</span></h2>' +
        records
          .map((t) => {
            const owner = findAgent(s, t.agentId);
            const deadline = t.date
              ? prettyDate(t.date, { month: 'short', day: 'numeric' }) +
                (t.time ? ' · ' + t.time : '')
              : '';
            return (
              '<div class="work-row' +
              (t.done ? ' completed' : '') +
              '"><button type="button" class="task-toggle" data-action="toggle-task" data-id="' +
              e(t.id) +
              '" aria-label="' +
              e((t.done ? 'Reopen ' : 'Complete ') + t.title) +
              '" aria-pressed="' +
              t.done +
              '">' +
              (t.done ? icon('check') : '') +
              '</button>' +
              '<button type="button" class="work-detail" data-action="edit-task" data-id="' +
              e(t.id) +
              '"><span class="work-name"><strong>' +
              e(t.title) +
              '</strong><small>' +
              (owner ? face(owner, true) : '') +
              e(owner?.name || 'Me') +
              '</small></span>' +
              '<span class="work-schedule">' +
              (t.reminderAt
                ? '<span title="Reminder set" aria-label="Reminder set">' + icon('bell') + '</span>'
                : '') +
              e(deadline) +
              '</span>' +
              icon('right') +
              '</button></div>'
            );
          })
          .join('') +
        '</section>'
      );
    })
    .join('');
  const none =
    '<article class="studio-empty task-empty"><span class="task-empty-icon">' +
    icon('tasks') +
    '</span><h2>' +
    (scope !== 'done' ? 'Your list is clear.' : 'No completed tasks yet.') +
    '</h2><p>' +
    (scope !== 'done'
      ? 'Add a task here or turn a message from your team into a next step.'
      : 'Use the circle next to an open task to mark it complete.') +
    '</p>' +
    (scope !== 'done'
      ? btn('new-task', 'Add a task', { className: 'studio-secondary', pictogram: 'plus' })
      : btn('filter-tasks', 'View open tasks', { id: 'open', className: 'studio-secondary' })) +
    '</article>';
  const filter = (id: string, label: string) =>
    controlButton({
      label,
      variant: 'ghost',
      attrs: { 'data-action': 'filter-tasks', 'data-id': id, 'aria-pressed': scope === id },
    });
  return (
    '<section class="page studio-page work-page">' +
    studioHead(
      'To do',
      btn('new-task', 'Add task', { className: 'studio-cta', pictogram: 'plus' }),
    ) +
    '<div class="work-tabs" aria-label="Filter tasks">' +
    filter('open', 'Open') +
    filter('done', 'Completed') +
    '</div><div class="work-list">' +
    (content || none) +
    '</div></section>'
  );
}

function plannerMonth(d: Date, delta: number) {
  const first = new Date(d.getFullYear(), d.getMonth() + delta, 1, 12);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0, 12);
  first.setDate(Math.min(d.getDate(), last.getDate()));
  return dateKey(first);
}

function monthSheet(s: Workspace, day: string, today: string) {
  const selected = localDate(day);
  const year = selected.getFullYear(),
    month = selected.getMonth();
  const first = new Date(year, month, 1, 12);
  const length = new Date(year, month + 1, 0, 12).getDate();
  const offset = (first.getDay() + 6) % 7;
  const dates = new Set([...s.events, ...s.tasks].map((item) => item.date).filter(Boolean));
  const count = Math.ceil((offset + length) / 7) * 7;
  const cells = Array.from({ length: count }, (_, index) => {
    const date = new Date(year, month, 1 - offset + index, 12),
      key = dateKey(date);
    const flags = [
      date.getMonth() !== month && 'outside',
      key === today && 'today',
      key === day && 'selected',
    ]
      .filter(Boolean)
      .join(' ');
    const name =
      prettyDate(key, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) +
      (dates.has(key) ? ', items scheduled' : '');
    return `<button type="button" class="plan-day ${flags}" data-action="date" data-id="${key}" aria-label="${e(name)}" aria-pressed="${key === day}"${key === today ? ' aria-current="date"' : ''}><span>${date.getDate()}</span>${dates.has(key) ? '<i aria-hidden="true"></i>' : ''}</button>`;
  }).join('');
  const nav = (delta: number, label: string, art: 'left' | 'right') =>
    btn('date', '', {
      id: plannerMonth(selected, delta),
      aria: label,
      pictogram: art,
      className: 'plan-step',
    });
  const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
    .map((weekday) => `<span aria-label="${weekday}">${weekday.slice(0, 1)}</span>`)
    .join('');
  return `<aside class="plan-month" aria-label="Month calendar"><div class="plan-month-heading"><h2>${e(prettyDate(day, { month: 'long', year: 'numeric' }))}</h2><div class="plan-pager">${nav(-1, 'Previous month', 'left')}${nav(1, 'Next month', 'right')}</div></div><div class="plan-weekdays" aria-hidden="true">${names}</div><div class="plan-grid">${cells}</div></aside>`;
}

export function calendarView(s: Workspace, day: string) {
  const today = dateKey();
  const items = agendaForDay(s, day);
  const date = localDate(day);
  const entries = items
    .map(({ kind, id, title, record, time }) => {
      const event = kind === 'event';
      const meta = event
        ? 'Event'
        : 'done' in record && record.done
          ? 'Completed task'
          : 'Task deadline';
      const duration =
        event && 'end' in record ? `<span class="plan-end">${e(record.end)}</span>` : '';
      return `<li><button type="button" class="plan-entry ${event ? 'is-event' : 'is-task'}${'done' in record && record.done ? ' is-done' : ''}" data-action="edit-${kind}" data-id="${e(id)}"><span class="plan-time">${e(time || 'All day')}${duration}</span><span class="plan-tick" aria-hidden="true"></span><span class="plan-description"><small>${meta}</small><strong>${e(title)}</strong></span>${icon('right')}</button></li>`;
    })
    .join('');
  const nav = (delta: number, label: string, art: 'left' | 'right') =>
    btn('date', '', {
      id: shiftDay(day, delta),
      aria: label,
      pictogram: art,
      className: 'plan-step',
    });
  const noItems = `<div class="studio-empty plan-empty"><div class="plan-empty-mark" aria-hidden="true">${icon('calendar')}</div><h3>No plans for this day</h3><div class="plan-empty-actions">${btn('new-event', 'Add an event', { className: 'plan-empty-link', pictogram: 'plus' })}${btn('new-task', 'Add a deadline', { className: 'plan-empty-link' })}</div></div>`;
  return `<section class="page studio-page plan-page"><header class="studio-head plan-head"><h1>Calendar</h1>${btn('calendar-add', 'Add to calendar', { className: 'studio-cta', pictogram: 'plus' })}</header><div class="plan-layout"><div class="plan-agenda"><div class="plan-day-heading"><div class="plan-date-block"><span class="plan-number" aria-hidden="true">${date.getDate()}</span><div><h2 aria-label="${e(prettyDate(day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}">${e(prettyDate(day, { weekday: 'long' }))}</h2><p>${e(prettyDate(day, { month: 'long', year: 'numeric' }))}</p></div></div><div class="plan-pager">${nav(-1, 'Previous day', 'left')}${btn('date', 'Today', { id: today, className: 'plan-today' })}${nav(1, 'Next day', 'right')}</div></div>${entries ? `<ol class="plan-entries">${entries}</ol>` : noItems}</div>${monthSheet(s, day, today)}</div></section>`;
}

type EditorRecord = Partial<Task & CalendarEvent>;
export function editorDialog(
  s: Workspace,
  kind: 'task' | 'event',
  record: EditorRecord | null | undefined,
  defaults: EditorRecord = {},
) {
  const task = kind === 'task';
  const r = { ...defaults, ...record };
  const dateInput = input({
    type: 'date',
    name: 'date',
    value: r.date || '',
    attrs: { required: !task },
  });
  const timeBox = (name: string, value?: string) =>
    input({ type: 'time', name, value: value || '', attrs: { required: !task } });
  const assignees = [{ id: '', name: 'Me' }, ...s.agents];
  return (
    '<form id="record-form" class="stack" data-kind="' +
    kind +
    '" data-id="' +
    e(record?.id || '') +
    '">' +
    field(
      'Title',
      input({
        name: 'title',
        value: r.title || '',
        attrs: { autocomplete: 'off', maxlength: 240, required: true },
      }),
    ) +
    (task
      ? selectField('Assigned to', {
          name: 'agentId',
          options: assignees,
          value: r.agentId || '',
        }) +
        (s.events.length
          ? selectField('For event', {
              name: 'eventId',
              options: [
                { id: '', name: 'None' },
                ...s.events
                  .filter((event) => event.date >= dateKey() || event.id === r.eventId)
                  .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start))
                  .slice(0, 60)
                  .map((event) => ({
                    id: event.id,
                    name: `${event.title} (${prettyDate(event.date, { month: 'short', day: 'numeric' })}, ${event.start})`,
                  })),
              ],
              value: r.eventId || '',
            })
          : '')
      : '') +
    '<div class="form-grid">' +
    field(task ? 'Due date' : 'Date', dateInput) +
    field(task ? 'Time' : 'From', timeBox(task ? 'time' : 'start', task ? r.time : r.start)) +
    (task ? '' : field('To', timeBox('end', r.end))) +
    '</div>' +
    field(
      'Remind me at',
      input({ type: 'datetime-local', name: 'reminder', value: instantInput(r.reminderAt || '') }),
    ) +
    (!s.settings.notifications
      ? '<p class="small muted">Enable notifications in Settings to receive reminders while Maxelle is open.</p>'
      : '') +
    (task && record?.id ? evidencePanel(s, record.id) : '') +
    (r.source ? button('source', 'Open source conversation', r.source.roomId, 'text-button') : '') +
    '<div class="actions form-actions">' +
    (record ? button('delete-' + kind, 'Delete', record.id, 'text-button') : '') +
    '' +
    submit('Save', 'primary') +
    '</div></form>'
  );
}
