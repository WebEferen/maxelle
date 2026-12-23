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

/** What moves behind the last button first, when the window is too small for everything. */
const leaveFirst = [
  'code',
  'documents',
  'integrations',
  'automations',
  'team',
  'tasks',
  'calendar',
  'activity',
];
/** How many buttons the menu has room for: a column beside the page, a row under a narrow one. */
export function menuRoom(width: number, height: number, update = false): number {
  if (width <= 630) return Math.max(4, Math.floor((width - 32) / 46));
  // The column also holds the portrait, the lines between groups and the collapse button.
  const room = height <= 590 ? (height * 0.88 - 117) / 41 : (height * 0.88 - 155) / 48;
  return Math.max(4, Math.floor(room) - (update ? 1 : 0));
}

/** A dot on a page's button. A page behind "..." puts one there too. */
export function markDock(id: NavigationPage, unread: boolean, label: string): void {
  const link = document.querySelector(`.dock-navigation [data-id="${id}"]`);
  if (!link) return;
  link.toggleAttribute('data-unread', unread);
  link.setAttribute('aria-label', label);
  const more = document.querySelector('.dock-more > .dock-link');
  if (document.querySelector('.dock-tray [data-unread]'))
    more?.setAttribute('aria-description', 'Something new inside');
  else more?.removeAttribute('aria-description');
}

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
  /** An offer opens the plans instead of the page. */
  code: 'on' | 'offer' | '' = '',
  room = Infinity,
  more = false,
): string {
  const active =
    page === 'room'
      ? 'chats'
      : page === 'memory' || page === 'log' || page === 'mind'
        ? 'activity'
        : page;
  const planName = plan === 'ultimate' ? 'Ultimate' : 'Premium';
  const name = expanded ? 'Collapse sidebar' : 'Expand sidebar';
  type Item = readonly [NavigationPage | 'code', string];
  const wanted: Item[][] = navigation.map((group) => [
    ...group,
    ...(code && group[0][0] === 'home' ? [['code', 'Code'] as const] : []),
  ]);
  const total = wanted.flat().length;
  // The button itself takes a place too.
  const away = new Set<string>(total > room ? leaveFirst.slice(0, total - room + 1) : []);
  const tray = wanted.flat().filter(([id]) => away.has(id));
  const offered = (id: string) => id === 'code' && code === 'offer';
  const target = (id: string) =>
    offered(id)
      ? `data-action="premium" data-focus="offer-${id}"`
      : `data-action="go" data-id="${id}"`;
  const named = (id: string, label: string) =>
    offered(id) ? `${label}, comes with Premium` : label;
  const link = ([id, label]: Item) => {
    const current = active === id ? ' aria-current="page"' : '';
    return `<button type="button" class="dock-link" ${target(id)} aria-label="${named(id, label)}"${current}>
      <span class="dock-glyph">${icon(id)}${offered(id) ? gem('premium') : ''}</span><span class="dock-label" aria-hidden="true">${label}</span>
      <span class="dock-tip" aria-hidden="true">${label}${offered(id) ? ' · Premium' : ''}</span></button>`;
  };
  const inside = tray.find(([id]) => id === active);
  const moreButton = tray.length
    ? `<div class="dock-more"${more ? ' data-open' : ''}><button type="button" class="dock-link" id="dock-more-button" data-action="menu-more" aria-label="More${inside ? `, ${inside[1]} is open` : ''}" aria-expanded="${more}" aria-controls="dock-tray"${inside ? ' aria-current="true"' : ''}>
      <span class="dock-glyph">${icon(inside ? inside[0] : 'more')}</span><span class="dock-label" aria-hidden="true">${inside ? inside[1] : 'More'}</span>
      <span class="dock-tip" aria-hidden="true">More</span></button>
      <div class="dock-tray" id="dock-tray" role="group" aria-label="More pages"${more ? '' : ' inert'}>${tray
        .map(
          ([id, label]) =>
            `<button type="button" ${target(id)} aria-label="${named(id, label)}"${active === id ? ' aria-current="page"' : ''}>${icon(id)}<span aria-hidden="true">${label}</span>${offered(id) ? gem('premium') : ''}</button>`,
        )
        .join('')}</div></div>`
    : '';
  const shown = wanted
    .map((group) => group.filter(([id]) => !away.has(id)))
    .filter((group) => group.length);
  const groups = shown
    .map(
      (group, index) =>
        `<div class="dock-group">${group.map(link).join('')}${index === shown.length - 1 ? moreButton : ''}</div>`,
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
