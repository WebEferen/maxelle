import { nextRun, type Automation, type Workspace } from '@maxelle/core';
import { issueRule } from '@maxelle/core/rules';
import {
  action as btn,
  escapeText as e,
  field,
  icon,
  input,
  selectField,
} from '@maxelle/design-system';
import { relativeTime } from '../relative-time.js';
import { button, face, findAgent, studioHead, submit } from './shared.js';

const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const week = [1, 2, 3, 4, 5, 6, 0];

export function daysText(days: readonly number[]): string {
  const key = week.filter((day) => days.includes(day)).join('');
  if (key === '1234560') return 'Every day';
  if (key === '12345') return 'Weekdays';
  if (key === '60') return 'Weekends';
  return week
    .filter((day) => days.includes(day))
    .map((day) => dayNames[day])
    .join(', ');
}

export const ideas = [
  {
    title: 'Morning plan',
    hint: 'Weekdays at 08:00',
    days: [1, 2, 3, 4, 5],
    time: '08:00',
    instruction: 'Help me plan today. Ask what matters most and suggest an order for the day.',
  },
  {
    title: 'End of day',
    hint: 'Weekdays at 17:00',
    days: [1, 2, 3, 4, 5],
    time: '17:00',
    instruction: 'Ask me what got done today and what should move to tomorrow. Keep it short.',
  },
  {
    title: 'Weekly review',
    hint: 'Fridays at 15:00',
    days: [5],
    time: '15:00',
    instruction: 'Guide me through a short review of this week and help me pick next week’s goals.',
  },
] as const;

const toggle = (id: string, name: string, on: boolean, disabled = false) =>
  `<label class="jx-toggle auto-toggle"><input type="checkbox" role="switch" class="jx-toggle__control" data-automation="${e(id)}" aria-label="${e(name)}"${on ? ' checked' : ''}${disabled ? ' disabled' : ''}><span class="jx-toggle__track" aria-hidden="true"></span></label>`;

function automationRow(s: Workspace, item: Automation, now: Date, running: boolean): string {
  const agent = findAgent(s, item.agentId);
  const next = nextRun(item, now);
  const where = item.web ? 'In the browser' : '';
  const status = running
    ? 'Working on it now'
    : next
      ? 'Next ' + relativeTime(next.toISOString(), now)
      : 'Off';
  return `<li class="auto-row${item.enabled ? '' : ' is-off'}" data-key="auto:${e(item.id)}"><button type="button" class="auto-open" data-action="automation-edit" data-id="${e(item.id)}">${face(agent)}<span class="auto-copy"><strong>${e(item.title)}</strong><span>${e([agent?.name ?? '', `${daysText(item.days)} at ${item.time}`, where, status].filter(Boolean).join(' · '))}</span></span></button>${toggle(item.id, item.title, item.enabled)}</li>`;
}

function issueRow(s: Workspace, native: boolean, unavailable: boolean): string {
  const rule = issueRule(s);
  const on = !!rule?.enabled;
  const agent = on ? findAgent(s, rule.agentId) : undefined;
  const about = !native
    ? 'Needs the desktop app'
    : on
      ? `${agent?.name ?? 'Your agent'} gets a review task for each new issue in ${rule.sourceName}${unavailable ? ' · Events are unavailable now, checking again' : ''}`
      : 'A new issue becomes a review task for the agent you pick';
  return `<li class="auto-row${on ? '' : ' is-off'}" data-key="auto:issues"><button type="button" class="auto-open" data-action="rule-configure" data-id=""${native ? '' : ' disabled'}>${agent ? face(agent) : `<span class="studio-face auto-mark">${icon('github')}</span>`}<span class="auto-copy"><strong>New GitHub issues</strong><span>${e(about)}</span></span></button>${on ? toggle('issues', 'New GitHub issues', true) : ''}</li>`;
}

export function automationsView(
  s: Workspace,
  {
    native,
    unavailable = false,
    running = new Set<string>(),
    now = new Date(),
  }: { native: boolean; unavailable?: boolean; running?: ReadonlySet<string>; now?: Date },
): string {
  const items = s.automations ?? [];
  const used = new Set(items.map((item) => item.title));
  const left = ideas.filter((idea) => !used.has(idea.title));
  const section = (title: string, rows: string) =>
    `<section class="auto-group"><h2>${title}</h2><ul>${rows}</ul></section>`;
  return (
    '<section class="page studio-page auto-page">' +
    studioHead(
      'Automations',
      btn('automation-new', 'New automation', { className: 'studio-cta', pictogram: 'plus' }),
    ) +
    '<p class="page-lead">Give an agent something to do at a set time. The result waits for you in a conversation. Runs happen while Maxelle is open.</p>' +
    (items.length
      ? section(
          'On a schedule',
          items.map((item) => automationRow(s, item, now, running.has(item.id))).join(''),
        )
      : '') +
    section('When something happens', issueRow(s, native, unavailable)) +
    (left.length
      ? section(
          'Ideas to start from',
          left
            .map(
              (idea) =>
                `<li class="auto-row"><button type="button" class="auto-open" data-action="automation-new" data-id="${e(idea.title)}"><span class="studio-face auto-mark">${icon('plus')}</span><span class="auto-copy"><strong>${e(idea.title)}</strong><span>${e(idea.hint)}</span></span></button></li>`,
            )
            .join(''),
        )
      : '') +
    '</section>'
  );
}

export function automationForm(
  s: Workspace,
  item: Automation | undefined,
  idea?: (typeof ideas)[number],
): string {
  const start = item ?? idea;
  const chosen: readonly number[] = start?.days ?? [1, 2, 3, 4, 5];
  const cloud = s.settings.provider !== 'ollama';
  return (
    `<form id="automation-form" class="stack" data-id="${e(item?.id ?? '')}">` +
    field(
      'Name',
      input({
        name: 'title',
        value: start?.title ?? '',
        attrs: { required: true, maxlength: 80, autocomplete: 'off', placeholder: 'Morning plan' },
      }),
    ) +
    selectField('Agent', {
      name: 'agentId',
      options: s.agents,
      value: item?.agentId ?? s.agents[0].id,
    }) +
    field(
      'What should they do?',
      `<textarea name="instruction" rows="4" maxlength="4000" required placeholder="Help me plan today.">${e(start?.instruction ?? '')}</textarea>`,
    ) +
    `<label class="auto-web"><input type="checkbox" name="web"${item?.web ? ' checked' : ''}><span>Use the browser<small>For anything that comes from the web. You see the window while it works.</small></span></label>` +
    '<fieldset class="auto-days"><legend>Days</legend>' +
    week
      .map(
        (day) =>
          `<label><input type="checkbox" name="days" value="${day}"${chosen.includes(day) ? ' checked' : ''}><span>${dayNames[day]}</span></label>`,
      )
      .join('') +
    '</fieldset>' +
    field(
      'Time',
      input({
        type: 'time',
        name: 'time',
        value: start?.time ?? '08:00',
        attrs: { required: true },
      }),
    ) +
    `<p class="small muted">If Maxelle is closed at that time, it runs when you open it later that day.${cloud ? ' Each run sends a message to your model provider.' : ''}</p>` +
    '<div class="actions form-actions">' +
    (item
      ? button('automation-delete', 'Delete', item.id, 'text-button') +
        button('automation-run', 'Run now', item.id)
      : '') +
    submit('Save') +
    '</div></form>'
  );
}
