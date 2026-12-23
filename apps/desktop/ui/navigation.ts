import type { Plan } from '../../../packages/sync/plan.js';
import { icon } from './view-helpers.js';
import type { CalendarViewMode, NavigationPage, Page } from './types.js';

const navigation = [
  [
    ['home', 'Dashboard'],
    ['team', 'Team'],
    ['activity', 'Activity'],
    ['chats', 'Conversations'],
    ['documents', 'Documents'],
  ],
  [
    ['calendar', 'Calendar'],
    ['tasks', 'Tasks'],
    ['automations', 'Automations'],
  ],
  [
    ['integrations', 'Integrations'],
    ['settings', 'Settings'],
  ],
] as const satisfies readonly (readonly (readonly [NavigationPage, string])[])[];

const preference = 'maxelle.navigation.expanded';
export function readSidebarPreference(): boolean {
  try {
    return localStorage.getItem(preference) === 'true';
  } catch {
    return false;
  }
}
export function writeSidebarPreference(expanded: boolean): void {
  try {
    localStorage.setItem(preference, String(expanded));
  } catch {
    /* Still applies to this session. */
  }
}

const calendarPreference = 'maxelle.calendar.view';
export function readCalendarView(): CalendarViewMode {
  try {
    return localStorage.getItem(calendarPreference) === 'week' ? 'week' : 'day';
  } catch {
    return 'day';
  }
}
export function writeCalendarView(view: CalendarViewMode): void {
  try {
    localStorage.setItem(calendarPreference, view);
  } catch {
    /* Still applies to this session. */
  }
}

const gem = (plan: Plan) =>
  `<svg class="dock-plan" data-plan="${plan}" viewBox="0 0 12 12" aria-hidden="true"><path fill="currentColor" d="M3 1.5h6L11.5 5 6 11 .5 5z"/><path fill="#fff" fill-opacity=".45" d="M3 1.5h6L7.8 5H4.2z"/></svg>`;

export function desktopShell(
  page: Page,
  expanded: boolean,
  content: string,
  update = '',
  plan: Plan = 'basic',
  code = false,
): string {
  const active =
    page === 'room'
      ? 'chats'
      : page === 'memory' || page === 'log' || page === 'mind'
        ? 'activity'
        : page;
  const planName = plan === 'ultimate' ? 'Ultimate' : 'Premium';
  const name = expanded ? 'Collapse sidebar' : 'Expand sidebar';
  const groups = navigation
    .map(
      (group) =>
        '<div class="dock-group">' +
        [...group, ...(code && group[0][0] === 'home' ? [['code', 'Code'] as const] : [])]
          .map(([id, label]) => {
            const current = active === id ? ' aria-current="page"' : '';
            return `<button type="button" class="dock-link" data-action="go" data-id="${id}" aria-label="${label}"${current}>
      <span class="dock-glyph">${icon(id)}</span><span class="dock-label" aria-hidden="true">${label}</span>
      <span class="dock-tip" aria-hidden="true">${label}</span></button>`;
          })
          .join('') +
        '</div>',
    )
    .join('');
  return `<a class="skip-link" href="#main-content">Skip to content</a><div class="workspace-shell" data-expanded="${expanded}">
    <aside class="dock-slot" aria-label="Workspace"><div class="workspace-dock"><span class="dock-lens" aria-hidden="true"></span>
      <button class="dock-brand" data-action="go" data-id="home" aria-label="Maxelle${plan === 'basic' ? '' : ' ' + planName}, go to Dashboard"${plan === 'basic' ? '' : ` title="Maxelle ${planName}"`}>
        <img src="./assets/maxelle-avatar.png" alt="" width="34" height="34">${plan === 'basic' ? '' : gem(plan)}<span aria-hidden="true">Maxelle</span>
      </button>
      <nav class="dock-navigation" id="workspace-navigation" aria-label="Main navigation">${groups}</nav>
      ${update}
      <button type="button" class="dock-link dock-toggle" data-action="toggle-sidebar" aria-label="${name}"
        aria-controls="workspace-navigation" aria-expanded="${expanded}">
        <span class="dock-glyph">${icon('sidebar')}</span><span class="dock-label" aria-hidden="true">Collapse</span>
        <span class="dock-tip" aria-hidden="true">${name}</span></button>
    </div></aside>
    <main class="workspace-main" id="main-content" tabindex="-1"><div class="workspace-content">${content}</div></main></div>`;
}
