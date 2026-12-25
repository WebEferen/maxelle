import {
  flowProblems,
  modelStaysHere,
  nextRun,
  runsHere,
  type Automation,
  type FlowService,
  type Workspace,
} from '@maxelle/core';
import { issueRule } from '@maxelle/core/rules';
import {
  action as btn,
  escapeText as e,
  field,
  icon,
  input,
  selectField,
  type IconName,
} from '@maxelle/design-system';
import type { Plan } from '../../../../packages/sync/plan.js';
import { relativeTime } from '../relative-time.js';
import { generalIdeas, toolIdeas, type Idea } from '../automation-ideas.js';
import { premiumRow } from './plan.js';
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

const toggle = (id: string, name: string, on: boolean, disabled = false) =>
  `<label class="jx-toggle auto-toggle"><input type="checkbox" role="switch" class="jx-toggle__control" data-automation="${e(id)}" aria-label="${e(name)}"${on ? ' checked' : ''}${disabled ? ' disabled' : ''}><span class="jx-toggle__track" aria-hidden="true"></span></label>`;

function automationRow(
  s: Workspace,
  item: Automation,
  now: Date,
  running: boolean,
  device: string | undefined,
  services: readonly FlowService[] | undefined,
): string {
  const agent = findAgent(s, item.agentId);
  const next = nextRun(item, now);
  const where = item.browser ? 'In the browser' : item.web ? 'Uses the web' : '';
  const elsewhere = runsHere(item, device) ? '' : 'On ' + (item.runsOn?.name ?? '');
  const agents = new Set(s.agents.map((entry) => entry.id));
  const unfinished = !!item.flow && flowProblems(item.flow, { agents, services }).size > 0;
  const byHand = !item.days.length;
  const status = running
    ? 'Working on it now'
    : unfinished
      ? 'Needs attention'
      : next
        ? 'Next ' + relativeTime(next.toISOString(), now)
        : byHand
          ? ''
          : 'Off';
  const when = byHand ? 'Only when you run it' : `${daysText(item.days)} at ${item.time}`;
  const what = item.flow ? 'Blocks' : (agent?.name ?? '');
  return `<li class="auto-row${item.enabled || byHand ? '' : ' is-off'}" data-key="auto:${e(item.id)}"><button type="button" class="auto-open" data-action="automation-edit" data-id="${e(item.id)}">${face(agent)}<span class="auto-copy"><strong>${e(item.title)}</strong><span>${e([what, when, where, elsewhere, status].filter(Boolean).join(' · '))}</span></span></button>${byHand ? '' : toggle(item.id, item.title, item.enabled)}</li>`;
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
    connected = new Set<string>(),
    unavailable = false,
    running = new Set<string>(),
    now = new Date(),
    device,
    plan = 'basic',
    services,
  }: {
    native: boolean;
    connected?: ReadonlySet<string>;
    unavailable?: boolean;
    running?: ReadonlySet<string>;
    now?: Date;
    /** This computer. */
    device?: string | undefined;
    plan?: Plan;
    services?: readonly FlowService[] | undefined;
  },
): string {
  const items = s.automations ?? [];
  const used = new Set(items.map((item) => item.title));
  const unused = (idea: Idea) => !used.has(idea.title);
  const suggested = toolIdeas(connected).filter(unused);
  const left = generalIdeas.filter(unused);
  const ideaRow = (idea: Idea, mark: IconName) =>
    `<li class="auto-row"><button type="button" class="auto-open" data-action="automation-new" data-id="${e(idea.title)}"><span class="studio-face auto-mark">${icon(mark)}</span><span class="auto-copy"><strong>${e(idea.title)}</strong><span>${e(idea.hint)}</span></span></button></li>`;
  const section = (title: string, rows: string) =>
    `<section class="auto-group"><h2>${title}</h2><ul>${rows}</ul></section>`;
  return (
    '<section class="page studio-page auto-page">' +
    studioHead(
      'Automations',
      '<div class="auto-new">' +
        btn('flow-new', 'Build with blocks', {
          className: 'studio-secondary',
          pictogram: 'branch',
        }) +
        btn('automation-new', 'New automation', { className: 'studio-cta', pictogram: 'plus' }) +
        '</div>',
    ) +
    '<p class="page-lead">Give an agent something to do at a set time. The result waits for you in a conversation. Runs happen while Maxelle is open.</p>' +
    (items.length
      ? section(
          'On a schedule',
          items
            .map((item) => automationRow(s, item, now, running.has(item.id), device, services))
            .join(''),
        )
      : '') +
    // Nothing can happen there before GitHub is connected.
    (connected.has('github-webhook') || issueRule(s)
      ? section('When something happens', issueRow(s, native, unavailable))
      : '') +
    (suggested.length
      ? section('Ideas from your tools', suggested.map((idea) => ideaRow(idea, idea.icon)).join(''))
      : '') +
    (left.length
      ? section('Ideas to start from', left.map((idea) => ideaRow(idea, 'plus')).join(''))
      : '') +
    premiumRow(
      plan,
      'Run them with your computer off',
      'Agents get their own computer in the cloud. Not open yet.',
    ) +
    '</section>'
  );
}

export function automationForm(
  s: Workspace,
  item: Automation | undefined,
  idea?: Idea,
  device?: string,
  /** The cloud may run it too. */
  cloudWorks = false,
): string {
  const start = item ?? idea;
  const chosen: readonly number[] = start?.days ?? [1, 2, 3, 4, 5];
  const cloud = s.agents.some((agent) => !modelStaysHere(s, agent.id));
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
      value: item?.agentId ?? idea?.agentId ?? s.agents[0].id,
    }) +
    '<div class="hash-field"><div class="mention-list" role="listbox" aria-label="Suggestions" id="automation-mentions" hidden></div>' +
    field(
      'What should they do?',
      `<textarea name="instruction" rows="4" maxlength="4000" required aria-autocomplete="list" aria-controls="automation-mentions" placeholder="Help me plan today.">${e(start?.instruction ?? '')}</textarea>`,
    ) +
    '</div>' +
    selectField('Anything from the web?', {
      name: 'web',
      options: [
        { id: '', name: 'Not needed' },
        { id: 'search', name: 'Search, open a browser only if that fails' },
        { id: 'browser', name: 'Always in a browser' },
      ],
      value: item?.browser ? 'browser' : item?.web ? 'search' : '',
    }) +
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
    (item && !runsHere(item, device)
      ? `<div class="auto-device"><p class="small muted">Runs on ${e(item.runsOn?.name)}.</p>${button('automation-move', 'Run on this computer', item.id, 'text-button')}</div>`
      : item && cloudWorks
        ? `<div class="auto-device"><p class="small muted">Runs on this computer.</p>${button('automation-cloud', 'Run in the cloud', item.id, 'text-button')}</div>`
        : '') +
    `<p class="small muted">If Maxelle is closed at that time, it runs when you open it later that day.${cloud ? ' Each run sends a message to your model provider.' : ''}</p>` +
    '<div class="actions form-actions">' +
    (item
      ? button('automation-delete', 'Delete', item.id, 'text-button') +
        button('flow-convert', 'Turn into blocks', item.id, 'text-button') +
        button('automation-run', 'Run now', item.id)
      : '') +
    submit('Save') +
    '</div></form>'
  );
}
