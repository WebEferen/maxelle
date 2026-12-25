import {
  agendaForDay,
  outsideEvents,
  type CalendarEvent,
  type OutsideEvent,
  type Task,
  type Workspace,
  placeNameLimit,
  recordPlace,
} from '@maxelle/core';
import { alsoIn, type AlsoIn } from './calendars.js';
import type { CalendarViewMode } from '../types.js';
import { clockText, groupTasks, hourRange, layoutDay, weekDays } from '../planner-layout.js';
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
import { eventLink } from '../meeting-actions.js';
import { dateKey, localDate, shiftDay, prettyDate, instantInput } from '../view-helpers.js';
import { emptyDay, emptyTasks } from './empty.js';
import { button, submit, findAgent, face, studioHead } from './shared.js';

export function tasksView(s: Workspace, showDone: boolean, draft = '') {
  const today = dateKey();
  const groups = groupTasks(s.tasks, today);
  const row = (t: Task, group: string) => {
    const owner = findAgent(s, t.agentId);
    const event = s.events.find((item) => item.id === t.eventId);
    const day =
      group === 'Today' ? '' : t.date && prettyDate(t.date, { month: 'short', day: 'numeric' });
    const deadline = [day, t.time].filter(Boolean).join(' · ');
    const about = [
      owner ? '<span class="task-owner">' + face(owner, true) + e(owner.name) + '</span>' : '',
      event ? '<span class="task-event">' + icon('calendar') + e(event.title) + '</span>' : '',
    ].join('');
    return (
      '<li class="work-row' +
      (t.done ? ' completed' : '') +
      '" data-motion="task:' +
      e(t.id) +
      (t.done ? ':done' : '') +
      '"><button type="button" class="task-toggle" data-action="toggle-task" data-id="' +
      e(t.id) +
      '" aria-label="' +
      e((t.done ? 'Reopen ' : 'Complete ') + t.title) +
      '" aria-pressed="' +
      t.done +
      '">' +
      icon('check') +
      '</button><button type="button" class="work-detail" data-action="edit-task" data-id="' +
      e(t.id) +
      '"><span class="work-name"><strong>' +
      e(t.title) +
      '</strong>' +
      (about ? '<small>' + about + '</small>' : '') +
      '</span><span class="work-schedule">' +
      (t.reminderAt
        ? '<span class="task-bell">' +
          icon('bell') +
          '<span class="sr-only">Reminder set</span></span>'
        : '') +
      e(deadline) +
      '</span></button></li>'
    );
  };
  const content = groups
    .map(([name, records]) => {
      const done = name === 'Done';
      const count = '<span class="work-count">' + records.length + '</span>';
      const heading = done
        ? '<button type="button" class="work-fold" data-action="toggle-done" aria-expanded="' +
          showDone +
          '">' +
          icon('right') +
          'Done ' +
          count +
          '</button>'
        : e(name) + ' ' + count;
      return (
        '<section class="work-group' +
        (name === 'Overdue' ? ' is-overdue' : '') +
        '"><h2>' +
        heading +
        '</h2>' +
        (done && !showDone ? '' : '<ul>' + records.map((t) => row(t, name)).join('') + '</ul>') +
        '</section>'
      );
    })
    .join('');
  const clear = !s.tasks.some((t) => !t.done);
  return (
    '<section class="page studio-page work-page">' +
    studioHead(
      'To do',
      btn('new-task', 'New task', { className: 'studio-cta', pictogram: 'plus' }),
    ) +
    '<form id="quick-task-form" class="quick-add">' +
    icon('plus') +
    '<label class="sr-only" for="quick-task">New task</label>' +
    '<input id="quick-task" name="title" maxlength="240" autocomplete="off" enterkeyhint="done" placeholder="Add a task and press Enter" value="' +
    e(draft) +
    '"></form><div class="work-list">' +
    (clear ? emptyTasks : '') +
    content +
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
  const dates = new Set(
    [...s.events, ...s.tasks, ...outsideEvents(s)].map((item) => item.date).filter(Boolean),
  );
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

function dayView(s: Workspace, day: string) {
  const today = dateKey();
  const items = agendaForDay(s, day);
  const date = localDate(day);
  const own = items.map(({ kind, id, title, record, time }) => {
    const event = kind === 'event';
    const meta = event
      ? 'Event'
      : 'done' in record && record.done
        ? 'Completed task'
        : 'Task deadline';
    const duration =
      event && 'end' in record ? `<span class="plan-end">${e(record.end)}</span>` : '';
    const take =
      event && 'start' in record && eventLink(record)
        ? btn('meeting-event', 'Take notes', { id, className: 'studio-text meet-take' })
        : '';
    const html = `<li data-motion="${kind}:${e(id)}:${day}"><button type="button" class="plan-entry ${event ? 'is-event' : 'is-task'}${'done' in record && record.done ? ' is-done' : ''}" data-action="edit-${kind}" data-id="${e(id)}"><span class="plan-time">${e(time || 'All day')}${duration}</span><span class="plan-tick" aria-hidden="true"></span><span class="plan-description"><small>${meta}</small><strong>${e(title)}</strong></span>${icon('right')}</button>${take}</li>`;
    return { time, html };
  });
  const theirs = outsideEvents(s, day).map((event) => {
    const { id, title, calendar, allDay, start, end } = event;
    const duration = allDay ? '' : `<span class="plan-end">${e(end)}</span>`;
    const html = `<li data-motion="outside:${e(id)}:${day}"><button type="button" class="plan-entry is-event is-outside" data-action="cal-event" data-id="${e(id)}"><span class="plan-time">${allDay ? 'All day' : e(start)}${duration}</span><span class="plan-tick" aria-hidden="true"></span><span class="plan-description"><small>${e(calendar)}</small><strong>${e(title)}</strong></span>${icon('right')}</button></li>`;
    return { time: allDay ? '' : start, html };
  });
  const entries = [...own, ...theirs]
    .sort((a, b) => a.time.localeCompare(b.time))
    .map(({ html }) => html)
    .join('');
  const nav = (delta: number, label: string, art: 'left' | 'right') =>
    btn('date', '', {
      id: shiftDay(day, delta),
      aria: label,
      pictogram: art,
      className: 'plan-step',
    });
  const noItems = emptyDay(
    `<div class="plan-empty-actions">${btn('new-event', 'Add an event', { className: 'plan-empty-link', pictogram: 'plus' })}${btn('new-task', 'Add a deadline', { className: 'plan-empty-link' })}</div>`,
  );
  return `<div class="plan-layout"><div class="plan-agenda"><div class="plan-day-heading"><div class="plan-date-block"><span class="plan-number" aria-hidden="true">${date.getDate()}</span><div><h2 aria-label="${e(prettyDate(day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}">${e(prettyDate(day, { weekday: 'long' }))}</h2><p>${e(prettyDate(day, { month: 'long', year: 'numeric' }))}</p></div></div><div class="plan-pager">${nav(-1, 'Previous day', 'left')}${btn('date', 'Today', { id: today, className: 'plan-today' })}${nav(1, 'Next day', 'right')}</div></div>${entries ? `<ol class="plan-entries">${entries}</ol>` : noItems}</div>${monthSheet(s, day, today)}</div>`;
}

const longDay = (key: string) =>
  prettyDate(key, { weekday: 'long', day: 'numeric', month: 'long' });

function weekView(s: Workspace, day: string, now: Date) {
  const today = dateKey(now);
  const days = weekDays(day);
  const events = s.events.filter((event) => days.includes(event.date));
  const theirs = outsideEvents(s).filter((event) => days.includes(event.date));
  const timed = theirs.filter((event) => !event.allDay);
  const clockNow = now.getHours() * 60 + now.getMinutes();
  const { start, end } = hourRange(
    [...events, ...timed],
    days.includes(today) ? clockNow : undefined,
  );
  const slots = Array.from({ length: (end - start) / 30 }, (_, index) => start + index * 30);
  // One slot is in the tab order; arrow keys move between the others.
  const entry = Math.max(start, 9 * 60);
  const heads = days
    .map(
      (key) =>
        `<button type="button" class="week-date${key === today ? ' today' : ''}" data-action="week-day" data-id="${key}" aria-label="${e(`${prettyDate(key, { weekday: 'short' })} ${localDate(key).getDate()}, open ${longDay(key)}`)}"${key === today ? ' aria-current="date"' : ''}><span>${e(prettyDate(key, { weekday: 'short' }))}</span> <strong>${localDate(key).getDate()}</strong></button>`,
    )
    .join('');
  const allDay = days
    .map((key) => {
      const chips = s.tasks
        .filter((task) => task.date === key)
        .sort((a, b) => a.time.localeCompare(b.time))
        .map(
          (task) =>
            `<li data-motion="chip:${e(task.id)}:${key}"><button type="button" class="week-chip${task.done ? ' is-done' : ''}" data-action="edit-task" data-id="${e(task.id)}" aria-label="${e(`${task.time ? task.time + ' ' : ''}${task.title}, task due ${longDay(key)}${task.done ? ', done' : ''}`)}" title="${e(task.title)}"><span>${e((task.time ? task.time + ' ' : '') + task.title)}</span></button></li>`,
        )
        .join('');
      const whole = theirs
        .filter((event) => event.allDay && event.date === key)
        .map(
          (event) =>
            `<li data-motion="chip:${e(event.id)}:${key}"><button type="button" class="week-chip is-outside" data-action="cal-event" data-id="${e(event.id)}" aria-label="${e(`${event.title}, all day ${longDay(key)}, ${event.calendar}`)}" title="${e(event.title)}"><span>${e(event.title)}</span></button></li>`,
        )
        .join('');
      return `<ul>${whole}${chips}</ul>`;
    })
    .join('');
  const columns = days
    .map((key) => {
      const cells = slots
        .map((from) => {
          const time = clockText(from);
          return `<button type="button" class="week-slot" data-action="slot" data-id="${key}|${time}" data-time="${time}" style="--from:${from}" tabindex="${key === day && from === entry ? 0 : -1}" aria-label="Add event ${e(longDay(key))} at ${time}"></button>`;
        })
        .join('');
      const blocks = layoutDay<CalendarEvent | OutsideEvent>(
        [...events, ...timed].filter((event) => event.date === key),
      )
        .map(({ event, from, to, column, columns }) => {
          const calendar = 'calendar' in event ? event.calendar : '';
          // The spoken name starts with what the block shows.
          const label = calendar
            ? `${event.title} ${event.start} ${calendar}, to ${event.end}, ${longDay(key)}`
            : `${event.title} ${event.start} to ${event.end}, ${longDay(key)}`;
          return `<button type="button" class="week-event${to - from < 45 ? ' is-short' : ''}${calendar ? ' is-outside' : ''}" data-motion="block:${e(event.id)}:${key}" data-action="${calendar ? 'cal-event' : 'edit-event'}" data-id="${e(event.id)}" style="--from:${from};--to:${to};--column:${column};--columns:${columns}" aria-label="${e(label)}" title="${e(event.title)}"><strong>${e(event.title)}</strong> <small>${e(calendar ? `${event.start} ${calendar}` : event.start)}</small></button>`;
        })
        .join('');
      const line =
        key === today
          ? `<div class="week-now" style="--now:${clockNow}" aria-hidden="true"></div>`
          : '';
      return `<div class="week-column${key === today ? ' today' : ''}" role="group" aria-label="${e(longDay(key))}">${cells}${blocks}${line}</div>`;
    })
    .join('');
  const hours = Array.from(
    { length: (end - start) / 60 },
    (_, index) =>
      `<span style="--from:${start + index * 60}">${clockText(start + index * 60)}</span>`,
  ).join('');
  const range =
    prettyDate(days[0], { day: 'numeric', month: 'short' }) +
    ' to ' +
    prettyDate(days[6], { day: 'numeric', month: 'short', year: 'numeric' });
  const nav = (delta: number, label: string, art: 'left' | 'right') =>
    btn('date', '', {
      id: shiftDay(day, delta),
      aria: label,
      pictogram: art,
      className: 'plan-step',
    });
  return `<div class="week" style="--start:${start};--end:${end}"><div class="week-heading"><h2>${e(range)}</h2><div class="plan-pager">${nav(-7, 'Previous week', 'left')}${btn('date', 'Today', { id: today, className: 'plan-today' })}${nav(7, 'Next week', 'right')}</div></div><div class="week-sheet"><div class="week-top"><div class="week-head"><span></span>${heads}</div><div class="week-allday"><span>All day</span>${allDay}</div></div><div class="week-body"><div class="week-hours" aria-hidden="true">${hours}</div>${columns}</div></div></div>`;
}

export function calendarView(
  s: Workspace,
  day: string,
  view: CalendarViewMode = 'day',
  now = new Date(),
  problem = '',
  asks = 0,
) {
  const choice = (id: CalendarViewMode, label: string) =>
    controlButton({
      label,
      variant: 'ghost',
      attrs: { 'data-action': 'calendar-view', 'data-id': id, 'aria-pressed': view === id },
    });
  return `<section class="page studio-page plan-page is-${view}"><header class="studio-head plan-head"><h1>Calendar</h1><div class="plan-head-actions">${btn('cal-calendars', 'Calendars', { className: 'studio-text' })}<div class="segmented-control" role="group" aria-label="Calendar view">${choice('day', 'Day')}${choice('week', 'Week')}</div>${btn('calendar-add', 'Add to calendar', { className: 'studio-cta', pictogram: 'plus' })}</div></header><p class="plan-problem" role="status">${e(problem)}</p>${asks ? `<p class="plan-asks">Google asks about ${asks === 1 ? '1 event' : asks + ' events'}${btn('cal-review', 'Review', { className: 'studio-text' })}</p>` : ''}${view === 'week' ? weekView(s, day, now) : dayView(s, day)}</section>`;
}

type EditorRecord = Partial<Task & CalendarEvent>;
export function editorDialog(
  s: Workspace,
  kind: 'task' | 'event',
  record: EditorRecord | null | undefined,
  defaults: EditorRecord = {},
  also: AlsoIn = { services: [], changed: { apple: new Map(), google: new Map() } },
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
  const at = record?.id ? recordPlace(s, kind, record.id) : undefined;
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
    (task
      ? ''
      : field(
          'Meeting link',
          input({
            type: 'url',
            name: 'link',
            value: r.link || '',
            attrs: { autocomplete: 'off', maxlength: 1024, placeholder: 'Meet, Zoom or Teams' },
          }),
        )) +
    (task ? '' : alsoIn(s, record?.id || '', also)) +
    (!task && record?.id ? button('meeting-event', 'Take notes', record.id, 'text-button') : '') +
    (!task && !record
      ? selectField('Repeat', {
          name: 'repeat',
          options: [
            { id: '', name: 'Does not repeat' },
            ...Array.from({ length: 11 }, (_, index) => ({
              id: String(index + 2),
              name: `Weekly, ${index + 2} events`,
            })),
          ],
          value: '',
        })
      : '') +
    field(
      'Where',
      input({
        name: 'place',
        value: at?.place.name ?? '',
        attrs: { autocomplete: 'off', maxlength: placeNameLimit, list: 'places' },
      }),
    ) +
    `<datalist id="places">${(s.places ?? []).map((place) => `<option value="${e(place.name)}"></option>`).join('')}</datalist>` +
    selectField('Remind me there', {
      name: 'placeRemind',
      options: [
        { id: '', name: 'No' },
        { id: 'arrive', name: 'When I arrive' },
        { id: 'leave', name: 'When I leave' },
      ],
      value: at?.link.remind ?? '',
    }) +
    (at && !at.place.located ? '<p class="small muted">Set this place on your phone.</p>' : '') +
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
