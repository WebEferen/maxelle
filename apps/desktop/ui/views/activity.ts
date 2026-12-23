import {
  assistantOf,
  type Brief,
  type BriefSection,
  type Overlap,
  type Slot,
  type Workspace,
  usage,
} from '@maxelle/core';
import type { RoutineSource } from '@maxelle/emotion';
import {
  button as control,
  escapeText as e,
  icon,
  titleBlock,
  type ButtonVariant,
  type IconName,
} from '@maxelle/design-system';
import type { Assistant } from '../assistant.js';
import {
  clashHeadline,
  factSource,
  factStatus,
  forYouItems,
  habitHeadline,
  homeItems,
  whyOf,
  type ForYouItem,
  type MovedMeeting,
  type SourceRef,
  type Why,
} from '../activity-model.js';
import { capitalize, relativeTime } from '../relative-time.js';
import { dateKey, prettyDate, shiftDay } from '../view-helpers.js';
import { logOf } from './log.js';

export interface ActivityViewOptions {
  now?: Date;
  /** Item keys whose "Why this" is expanded. */
  open?: ReadonlySet<string>;
  moved?: readonly MovedMeeting[];
}

export const sourceNames: Record<RoutineSource, string> = {
  calendar: 'Calendar',
  tasks: 'Tasks',
  threads: 'Conversations',
  connectors: 'Connector events',
  actions: 'Actions',
};

export function act(
  name: string,
  label: string,
  {
    id = '',
    variant = 'secondary',
    pictogram,
    aria,
    className = '',
    attrs = {},
  }: {
    id?: string;
    variant?: ButtonVariant;
    pictogram?: IconName;
    aria?: string;
    className?: string;
    attrs?: Record<string, string | boolean>;
  } = {},
): string {
  return control({
    label: variant === 'icon' ? '' : label,
    variant,
    icon: pictogram ? icon(pictogram) : '',
    className: 'act ' + className,
    attrs: {
      'data-action': name,
      'data-id': id,
      ...(variant === 'icon' ? { 'aria-label': aria ?? label, title: label } : {}),
      ...(aria && variant !== 'icon' ? { 'aria-label': aria } : {}),
      ...attrs,
    },
  });
}

export function sourceChip(source: SourceRef, text = source.label): string {
  const glyph = { task: 'tasks', event: 'calendar', message: 'chats', room: 'chats' } as const;
  const kind = { task: 'Task', event: 'Event', message: 'Message in', room: 'Conversation' };
  return (
    `<button type="button" class="source-chip" data-action="assist-open-${source.kind}" data-id="${e(source.id)}" aria-label="Open ${kind[source.kind].toLowerCase()} ${e(source.label)}">` +
    icon(glyph[source.kind]) +
    `<span>${e(text)}</span></button>`
  );
}

function disclosure(key: string, label: string, open: boolean, body: string): string {
  const id = 'more-' + key.replace(/[^a-zA-Z0-9_-]/g, '-');
  return (
    `<button type="button" class="more-toggle" data-action="assist-why" data-id="${e(key)}" aria-expanded="${open}" aria-controls="${e(id)}"><span>${label}</span>${icon('right')}</button>` +
    `<div class="more-body" id="${e(id)}"${open ? '' : ' hidden'}>${body}</div>`
  );
}
const whyBody = (why: Why) =>
  `<p>${e(why.reason)}</p>` +
  (why.sources.length
    ? `<div class="chips">${why.sources.map((source) => sourceChip(source)).join('')}</div>`
    : '');

const openTasks = (state: Workspace, brief: Brief) =>
  brief.facts.filter((fact) => fact.section === 'open' && factStatus(state, fact) === 'current')
    .length;
export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function card(
  item: Pick<ForYouItem, 'key' | 'kind'>,
  {
    glyph,
    title,
    context,
    actions,
    detail = '',
    extra = '',
  }: {
    glyph: IconName;
    title: string;
    context: string;
    actions: string;
    detail?: string;
    extra?: string;
  },
): string {
  return (
    `<li class="for-item for-${item.kind}" data-key="${e(item.key)}">` +
    `<span class="for-glyph">${icon(glyph)}</span>` +
    `<div class="for-text"><h3 tabindex="-1">${title}</h3><p class="for-context">${context}</p></div>` +
    (detail ? `<div class="for-detail">${detail}</div>` : '') +
    `<div class="for-actions">${actions}</div>` +
    (extra ? `<div class="for-more">${extra}</div>` : '') +
    '</li>'
  );
}

export function dayName(date: string, now: Date): string {
  const today = dateKey(now);
  if (date === today) return 'today';
  if (date === shiftDay(today, 1)) return 'tomorrow';
  return prettyDate(date, { weekday: 'long', month: 'short', day: 'numeric' });
}
const span = (slot: Slot) => `${slot.start} to ${slot.end}`;

function clashView(state: Workspace, key: string, overlap: Overlap, now: Date): string {
  const { event, other, slot } = overlap;
  const reminders =
    Boolean(event.reminderAt) ||
    state.tasks.some((task) => task.eventId === event.id && !task.done && task.reminderAt);
  const shown = JSON.stringify({ key: overlap.key, slot });
  const time = (label: string, at: Slot, className: string) =>
    `<div class="${className}"><span>${label}</span><strong>${e(span(at))}</strong><small>${e(capitalize(dayName(at.date, now)))}</small></div>`;
  return card(
    { key, kind: 'clash' },
    {
      glyph: 'calendar',
      title: e(clashHeadline(overlap)),
      context: e(`${other.title} is ${span(other)}, ${dayName(other.date, now)}`),
      actions:
        act('assist-clash-approve', 'Approve reschedule', { id: shown, variant: 'primary' }) +
        act('assist-clash-keep', 'Keep both', { id: overlap.key, variant: 'ghost' }),
      detail:
        `<div class="clash-times">${time('Now', event, 'clash-was')}${icon('arrow')}${time('Proposed', slot, 'clash-new')}</div>` +
        `<p class="clash-note">Nothing changes until you approve.${reminders ? ' Linked reminders move with it.' : ''}</p>`,
    },
  );
}

function movedView(state: Workspace, key: string, moved: MovedMeeting, now: Date): string {
  const event = state.events.find((entry) => entry.id === moved.eventId);
  if (!event) return '';
  return card(
    { key, kind: 'moved' },
    {
      glyph: 'check',
      title: `${e(event.title)} moved`,
      context: e(
        `Now ${span(event)}, ${dayName(event.date, now)}.` +
          (moved.reminders ? ` ${plural(moved.reminders, 'linked reminder')} moved with it.` : ''),
      ),
      actions: act('assist-open-event', 'Open event', { id: event.id }),
    },
  );
}

const offerGlyphs: Partial<Record<string, IconName>> = {
  reply: 'chats',
  loop: 'chats',
  brief: 'calendar',
  focus: 'calendar',
  move: 'tasks',
  lighten: 'tasks',
};

/** Everything else only opens the thing it is about. */
const offerVerbs: Partial<Record<string, string>> = {
  'draft-reply': 'Draft it',
  'move-task': 'Move it',
  'lighten-day': 'Move it',
  'protect-time': 'Keep it free',
};

function offerView(item: ForYouItem & { kind: 'offer' }, extra: string): string {
  const { proposal, ready } = item.offer;
  const answer = (name: string, label: string) =>
    act(name, label, { id: proposal.id, variant: 'ghost' });
  const doIt = (part: typeof proposal, variant: ButtonVariant) => {
    const label = offerVerbs[part.action] ?? 'Open';
    return act('assist-offer-do', label, { id: part.id, variant, aria: `${label}: ${part.title}` });
  };
  const rows = proposal.items?.map(
    (part) => `<li><span>${e(part.title)}</span>${doIt(part, 'secondary')}</li>`,
  );
  return card(item, {
    glyph: offerGlyphs[proposal.kind] ?? 'clock',
    title: e(proposal.title),
    context: `${e(proposal.why.what)} <small>${e(proposal.why.whyNow)}</small>`,
    detail: rows
      ? `<ul class="offer-parts">${rows.join('')}</ul>`
      : ready.length
        ? `<ul class="offer-ready" aria-label="Ready for you">${ready.map((line) => `<li>${e(line)}</li>`).join('')}</ul>`
        : '',
    actions:
      (rows ? '' : doIt(proposal, 'primary')) +
      answer('assist-offer-later', 'Not now') +
      answer('assist-offer-never', 'Don’t ask about this'),
    extra,
  });
}

function itemView(state: Workspace, item: ForYouItem, now: Date, open: ReadonlySet<string>) {
  const why = whyOf(state, item);
  const extra = why ? disclosure(item.key, 'Why this', open.has(item.key), whyBody(why)) : '';
  if (item.kind === 'clash') return clashView(state, item.key, item.overlap, now);
  if (item.kind === 'moved') return movedView(state, item.key, item.moved, now);
  if (item.kind === 'ask') {
    const { routine } = item;
    const next = routine.next
      ? ' · next ' +
        relativeTime(new Date(`${routine.next.date}T${routine.next.start}`).toISOString(), now)
      : '';
    return card(item, {
      glyph: 'activity',
      title: `You usually prepare before ${e(routine.title)}.`,
      context: `Want a private brief ready next time?<small>Seen before ${routine.seen} of the last ${routine.occurrences} meetings${e(next)}. If you say no, I remember and won’t ask again.</small>`,
      actions:
        act('assist-yes', 'Yes, prepare it', { id: routine.id, variant: 'primary' }) +
        act('assist-no', 'No thanks', { id: routine.id, variant: 'ghost' }),
      extra,
    });
  }
  if (item.kind === 'brief') {
    const { brief } = item;
    const count = openTasks(state, brief);
    return card(item, {
      glyph: 'learn',
      title: `Brief for ${e(brief.title)}`,
      context: e(
        [
          capitalize(relativeTime(brief.startsAt, now)),
          count ? plural(count, 'open task') : plural(brief.facts.length, 'note'),
          item.opened ? 'opened' : '',
        ]
          .filter(Boolean)
          .join(' · '),
      ),
      actions: act('assist-brief', 'Open brief', {
        id: brief.id,
        variant: item.opened ? 'secondary' : 'primary',
      }),
      extra,
    });
  }
  if (item.kind === 'offer') return offerView(item, extra);
  if (item.kind === 'habit') {
    const { habit } = item;
    const repeat = habit.kind === 'repeat';
    return card(item, {
      glyph: repeat ? 'automations' : 'chats',
      title: e(habitHeadline(habit)),
      context: e(
        repeat
          ? `Around ${habit.time}. I can do it by myself from now on.`
          : 'Pick it up where you left off?',
      ),
      actions:
        (repeat
          ? act('habit-automate', 'Set it up', { id: habit.key, variant: 'primary' })
          : act('assist-open-room', 'Open', { id: habit.roomId, variant: 'primary' })) +
        act('assist-habit-no', 'Not needed', { id: habit.key, variant: 'ghost' }),
      extra,
    });
  }
  const { reminder } = item;
  const due = item.kind === 'due';
  const open_ = act(`assist-open-${reminder.kind}`, 'Open', {
    id: reminder.recordId,
    variant: 'secondary',
    aria: 'Open ' + reminder.title,
  });
  const primary =
    reminder.kind === 'task'
      ? act('assist-done', 'Done', {
          id: reminder.recordId,
          variant: due ? 'primary' : 'secondary',
          aria: 'Mark done: ' + reminder.title,
        }) + act('assist-open-task', 'Open', { id: reminder.recordId, variant: 'ghost' })
      : open_;
  return card(item, {
    glyph: 'bell',
    title: e(reminder.title),
    context: e(
      `${reminder.kind === 'task' ? 'Task' : 'Event'} reminder · ${due ? 'due ' : ''}${relativeTime(reminder.at, now)}`,
    ),
    actions:
      primary +
      (due
        ? act('assist-remind-later', 'Remind me in an hour', {
            id: reminder.id,
            variant: 'icon',
            pictogram: 'clock',
          }) +
          act('assist-remind-dismiss', 'Dismiss reminder', {
            id: reminder.id,
            variant: 'icon',
            pictogram: 'close',
          })
        : ''),
  });
}

/** One thing at a time by the shape on Home. `after` is the key the person moved on from. */
export function homeNote(
  state: Workspace,
  assistant: Assistant,
  after = '',
  now = new Date(),
): string {
  const items = homeItems(state, assistant, now);
  const at = (items.findIndex((item) => item.key === after) + 1) % (items.length || 1);
  const item = items[at];
  if (!item) return '';
  const body =
    item.kind === 'clash'
      ? // Both times have to be seen before a move is approved, and there is no room for them here.
        card(item, {
          glyph: 'calendar',
          title: e(clashHeadline(item.overlap)),
          context: 'I found a free time for it.',
          actions: act('go', 'Review', { id: 'activity', variant: 'primary' }),
        })
      : item.kind === 'offer' && item.offer.proposal.items
        ? card(item, {
            glyph: 'clock',
            title: e(item.offer.proposal.title),
            context: e(item.offer.proposal.why.what),
            actions: act('go', 'Review', { id: 'activity', variant: 'primary' }),
          })
        : itemView(state, item, now, new Set());
  const next =
    items.length > 1
      ? act('home-note-next', `${at + 1} of ${items.length}`, {
          id: item.key,
          variant: 'ghost',
          pictogram: 'right',
          aria: `Next suggestion, ${at + 1} of ${items.length} shown`,
          className: 'home-note-next',
        })
      : '';
  return `<section class="home-note" aria-label="From Maxelle" data-key="note:${e(item.key)}"><h2 class="sr-only">From Maxelle</h2><ul>${body}</ul>${next}</section>`;
}

function emptyState(state: Workspace): string {
  const on = assistantOf(state).routines.enabled;
  return (
    `<div class="for-calm" data-key="empty:${on ? 'clear' : 'off'}"><h3>Nothing needs you right now</h3>` +
    (on
      ? '<p>Briefs, questions and reminders show up here when they are useful.</p>'
      : '<p>Learning is off, so Maxelle prepares nothing ahead. Reminders still show up here.</p>' +
        act('assist-sources', 'Choose sources', { variant: 'primary' })) +
    '</div>'
  );
}

/** The log stores the new date as data, so only that trailing date is reworded. */
const readableMove = (title: string) =>
  title.replace(
    / to (\d{4}-\d{2}-\d{2}), (\d{2}:\d{2})$/,
    (_, date: string, time: string) =>
      ` to ${prettyDate(date, { month: 'short', day: 'numeric' })}, ${time}`,
  );

/** One square per day, like a wall of small windows. */
function usageSection(state: Workspace, now: Date): string {
  const { weeks, messages, answers, automations, activeDays, busiest } = usage(state, now);
  const dayText = (date: string) =>
    new Date(date + 'T12:00').toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    });
  const summary = activeDays
    ? `${plural(messages, 'message')} from you, ${plural(answers, 'answer')} and ${plural(automations, 'automation run')} on ${plural(activeDays, 'day')} in the last ${weeks.length} weeks.${busiest ? ` The busiest was ${dayText(busiest.date)}.` : ''}`
    : 'Days when you talk to your agents light up here.';
  const cells = weeks
    .flat()
    .map(
      (day) =>
        `<i data-level="${day.level}" title="${e(`${dayText(day.date)}: ${day.total ? `${plural(day.messages, 'message')}, ${plural(day.answers, 'answer')}` : 'nothing'}`)}"></i>`,
    )
    .join('');
  return (
    '<section aria-labelledby="usage"><h2 id="usage">Your days with Maxelle</h2>' +
    `<div class="usage-tiles" role="img" aria-label="${e(summary)}">${cells}</div>` +
    `<div class="usage-foot"><p>${e(summary)}</p><span class="usage-key" aria-hidden="true">Less${[0, 1, 2, 3, 4].map((level) => `<i data-level="${level}"></i>`).join('')}More</span></div></section>`
  );
}

function aside(state: Workspace, now: Date): string {
  const { routines, memory } = assistantOf(state);
  const recent = logOf(state).slice(0, 3);
  const guesses = memory.filter((note) => note.status === 'inferred').length;
  const sources = routines.enabled
    ? routines.sources.map((source) => sourceNames[source]).join(', ')
    : 'Off';
  const log = recent
    .map(
      (entry) =>
        `<li><strong>${e(readableMove(entry.text))}</strong><time datetime="${e(entry.at)}">${e(capitalize(relativeTime(entry.at, now)))}</time></li>`,
    )
    .join('');
  return (
    '<aside class="activity-side" aria-label="About Maxelle">' +
    '<section><h2>Memory</h2>' +
    `<button type="button" class="side-link" data-action="assist-memory" data-id=""><span>${memory.length ? plural(memory.length, 'note') : 'No notes yet'}${guesses ? `<small>${guesses} ${guesses === 1 ? 'guess' : 'guesses'} to confirm</small>` : ''}</span>${icon('right')}</button></section>` +
    '<section><h2>What Maxelle knows</h2>' +
    `<button type="button" class="side-link" data-action="assist-mind" data-id=""><span>See it as a map</span>${icon('right')}</button></section>` +
    '<section><h2>Learning from</h2>' +
    `<button type="button" class="side-link" data-action="assist-sources" data-id=""><span>${e(sources)}</span>${icon('right')}</button></section>` +
    '<section><h2>What agents did</h2>' +
    `<button type="button" class="side-link" data-action="assist-log" data-id=""><span>${log ? 'See everything' : 'Nothing yet'}</span>${icon('right')}</button>` +
    (log ? `<ol class="action-log">${log}</ol>` : '') +
    '</section></aside>'
  );
}

export function activityPage(
  state: Workspace,
  assistant: Assistant,
  { now = new Date(), open = new Set<string>(), moved }: ActivityViewOptions = {},
): string {
  const items = forYouItems(state, assistant, now, moved);
  const list = (entries: ForYouItem[]) =>
    `<ul class="for-list">${entries.map((item) => itemView(state, item, now, open)).join('')}</ul>`;
  const current = items.filter((item) => item.kind !== 'upcoming');
  const upcoming = items.filter((item) => item.kind === 'upcoming');
  const offNote =
    !assistantOf(state).routines.enabled && current.length
      ? `<p class="for-note">Learning is off. ${act('assist-sources', 'Choose sources', { variant: 'ghost' })}</p>`
      : '';
  return (
    '<section class="page studio-page activity-page" data-key="page:activity">' +
    titleBlock('Activity') +
    '<div class="activity-grid"><div class="activity-main"><section aria-labelledby="for-you"><h2 id="for-you" tabindex="-1">For you</h2>' +
    (current.length ? list(current) : emptyState(state)) +
    offNote +
    '</section>' +
    (upcoming.length
      ? '<section aria-labelledby="coming-up"><h2 id="coming-up">Coming up</h2>' +
        list(upcoming) +
        '</section>'
      : '') +
    usageSection(state, now) +
    '</div>' +
    aside(state, now) +
    '</div></section>'
  );
}

const sections: [BriefSection, string][] = [
  ['agreed', 'Agreed'],
  ['open', 'Still open'],
  ['next', 'Next decision'],
];
const statusNames = {
  current: '',
  gone: 'Source deleted',
  changed: 'Source changed since',
  done: 'Done since',
} as const;

export function briefDialog(state: Workspace, brief: Brief, now = new Date()): string {
  const rating = assistantOf(state).routines.ratings.find(
    (entry) => entry.routineId === brief.routineId && entry.eventId === brief.eventId,
  );
  const body = sections
    .map(([section, label]) => {
      const facts = brief.facts.filter((fact) => fact.section === section);
      const rows = facts
        .map((fact) => {
          const status = factStatus(state, fact);
          const source = factSource(state, fact);
          return (
            `<li class="fact" data-status="${status}"><p>${e(fact.text)}</p><div class="fact-meta">` +
            (source ? sourceChip(source, source.kind === 'task' ? 'Task' : source.label) : '') +
            (status === 'current' ? '' : `<span class="fact-flag">${statusNames[status]}</span>`) +
            '</div></li>'
          );
        })
        .join('');
      return `<section class="brief-section"><h3>${label}</h3>${rows ? `<ul>${rows}</ul>` : '<p class="brief-none">Nothing recorded.</p>'}</section>`;
    })
    .join('');
  const choice = (name: string, value: string, label: string, on: boolean) =>
    act(name, label, {
      id: brief.id + '|' + value,
      variant: 'ghost',
      className: 'choice',
      attrs: { 'aria-pressed': String(on) },
    });
  return (
    `<div class="brief"><p class="brief-meta">${e(
      [
        'Starts ' + relativeTime(brief.startsAt, now),
        'Prepared ' + relativeTime(brief.createdAt, now),
        brief.method === 'local-model' ? 'Chosen by local model' : 'Chosen by rules',
      ].join(' · '),
    )}</p>${body}` +
    '<div class="brief-feedback">' +
    '<div role="group" aria-label="Was this useful?"><span>Was this useful?</span>' +
    choice('assist-useful', 'yes', 'Yes', rating?.useful === true) +
    choice('assist-useful', 'no', 'No', rating?.useful === false) +
    '</div><div role="group" aria-label="Timing"><span>Timing</span>' +
    choice('assist-timing', 'early', 'Too early', rating?.timing === 'early') +
    choice('assist-timing', 'good', 'Right', rating?.timing === 'good') +
    choice('assist-timing', 'late', 'Too late', rating?.timing === 'late') +
    '</div></div></div>'
  );
}
