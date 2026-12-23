import {
  assistantOf,
  helpNames,
  mutedNow,
  proactiveOf,
  mindGroupNames,
  mindGroups,
  mindLimit,
  type MindGroup,
  type MindMap,
  type MindNode,
  type Workspace,
} from '@maxelle/core';
import type { HelpKind, Learned, Level } from '@maxelle/emotion';
import { escapeText as e, select, titleBlock } from '@maxelle/design-system';
import { prettyDate, dateKey } from '../view-helpers.js';
import { act } from './activity.js';

export type MindFilter = 'all' | MindGroup;
export interface MindOptions {
  filter: MindFilter;
  selected: string;
  from: 'activity' | 'memory';
}

/** What the sphere and the list show for this filter. */
export function mindSlice({ nodes, links }: MindMap, filter: MindFilter, selected: string) {
  const list = nodes.filter((node) => filter === 'all' || node.group === filter);
  const chosen = list.find((node) => node.id === selected);
  const points = list.slice(0, mindLimit);
  // One picked from further down the list still gets its ray.
  if (chosen && !points.includes(chosen)) points[points.length - 1] = chosen;
  return { list, points, links, chosen };
}

const level = (strength: number) => Math.max(1, Math.min(5, Math.ceil(strength * 5)));

function row(node: MindNode, selected: boolean): string {
  const filled = level(node.strength);
  return (
    `<li><button type="button" class="mind-item" data-action="assist-mind-select" data-id="${e(node.id)}"${selected ? ' aria-current="true"' : ''}>` +
    `<span class="mind-item-title">${e(node.title)}</span>` +
    `<span class="mind-meter" aria-hidden="true">${[1, 2, 3, 4, 5].map((i) => `<i${i <= filled ? ' data-on' : ''}></i>`).join('')}</span>` +
    `<span class="sr-only">, strength ${filled} of 5</span></button></li>`
  );
}

/** A deletion with no dialog of its own in the app gets one here. */
const actionName = (action: string) =>
  action === 'automation-delete' ? 'assist-mind-delete-automation' : action;

function panel(node: MindNode | undefined): string {
  if (!node)
    return '<aside class="mind-panel is-idle" aria-label="Details"><p>Choose a point on the sphere or a line in the list to see where it comes from.</p></aside>';
  const { source, count, since } = node.evidence;
  const fact = (term: string, value: string) => `<div><dt>${term}</dt><dd>${e(value)}</dd></div>`;
  return (
    `<aside class="mind-panel" aria-labelledby="mind-title" data-key="mind:${e(node.id)}">` +
    `<p class="mind-kind">${mindGroupNames[node.group]}</p>` +
    `<h2 id="mind-title" tabindex="-1">${e(node.title)}</h2>` +
    `<p class="mind-detail">${e(node.detail)}</p><dl>` +
    fact('From', count > 1 ? `${source}, ${count} times` : source) +
    (since ? fact('Since', prettyDate(dateKey(new Date(since)))) : '') +
    fact('How it helps', node.use) +
    '</dl><div class="mind-actions">' +
    node.actions
      .map((entry, index) =>
        act(actionName(entry.action), entry.label, {
          id: entry.id,
          variant: index ? 'ghost' : 'secondary',
        }),
      )
      .join('') +
    '</div>' +
    act('assist-mind-close', 'Close', {
      variant: 'icon',
      pictogram: 'close',
      className: 'mind-close',
    }) +
    '</aside>'
  );
}

export interface LevelRow {
  kind: HelpKind;
  name: string;
  hint: string;
  /** Empty while the level follows the person's answers. Missing where nothing is prepared. */
  level?: string;
  forget: boolean;
}

/** Kinds this computer can offer, and whether there is anything it could get ready for them. */
const offered = {
  brief: true,
  review: false,
  reply: true,
  loop: true,
  move: true,
  lighten: true,
  focus: true,
  digest: false,
} as const;
const earnedSays: Record<Level, string> = {
  suggest: 'I only tell you',
  prepare: 'I get it ready first',
  approve: 'I get it ready first',
};

export function levelRows(state: Workspace, learned: Learned): LevelRow[] {
  const muted = [...mutedNow(proactiveOf(state))];
  if (!assistantOf(state).attention.enabled && !learned.welcome.length) return [];
  return (Object.keys(offered) as (keyof typeof offered)[]).map((kind) => {
    const { level, pinned } = learned.levels[kind];
    const answers = learned.welcome.find((entry) => entry.kind === kind)?.answers ?? 0;
    const refused = muted.filter((key) => key === kind || key.startsWith(kind + ':')).length;
    const hint = [
      answers ? `Offered ${answers} ${answers === 1 ? 'time' : 'times'}.` : 'Not offered yet.',
      refused ? 'You told me to drop some of these.' : '',
      offered[kind] && !pinned ? `For now ${earnedSays[level]}.` : '',
    ];
    return {
      kind,
      name: helpNames[kind],
      hint: hint.filter(Boolean).join(' '),
      ...(offered[kind]
        ? { level: pinned ? (level === 'suggest' ? 'suggest' : 'prepare') : '' }
        : {}),
      forget: answers > 0 || pinned || refused > 0,
    };
  });
}

function levelSection(rows: readonly LevelRow[]): string {
  if (!rows.length) return '';
  const items = rows
    .map(
      (row) =>
        `<li data-key="level:${row.kind}"><span class="set-copy"><span class="set-title">${row.name}</span><span class="set-hint">${e(row.hint)}</span></span>` +
        (row.level === undefined
          ? ''
          : select({
              options: [
                { value: '', label: 'Decide from my answers' },
                { value: 'suggest', label: 'Only tell me' },
                { value: 'prepare', label: 'Get it ready first' },
              ],
              value: row.level,
              attrs: { 'data-help-level': row.kind, 'aria-label': `How far to go: ${row.name}` },
            })) +
        (row.forget
          ? act('assist-help-forget', 'Forget', {
              id: row.kind,
              variant: 'ghost',
              aria: 'Forget what I learned about ' + row.name.toLowerCase(),
            })
          : '') +
        '</li>',
    )
    .join('');
  return (
    '<section class="mind-levels" aria-labelledby="mind-levels"><h2 id="mind-levels">How far I may go</h2>' +
    '<p class="set-hint">Nothing is sent, bought, deleted or changed without your click.</p>' +
    `<ul>${items}</ul></section>`
  );
}

export function mindPage(
  map: MindMap,
  { filter, selected, from }: MindOptions,
  levels: readonly LevelRow[] = [],
): string {
  const { list, points, chosen } = mindSlice(map, filter, selected);
  const head =
    '<section class="page studio-page mind-page" data-key="page:mind">' +
    titleBlock(
      'What Maxelle knows',
      '',
      act('assist-mind-back', from === 'memory' ? 'Memory' : 'Activity', {
        variant: 'ghost',
        pictogram: 'left',
      }),
    );
  const stage =
    '<div class="mind-view"><div class="mind-stage" aria-hidden="true">' +
    mindGroups
      .filter((group) => points.some((node) => node.group === group))
      .map(
        (group) => `<span class="mind-label" data-group="${group}">${mindGroupNames[group]}</span>`,
      )
      .join('') +
    '</div><p class="mind-caption" aria-hidden="true"></p></div>';
  if (!map.nodes.length)
    return (
      head +
      '<p class="page-lead">Nothing yet. This fills as you talk to your agents, save notes and let Maxelle learn from your tasks and calendar.</p>' +
      stage +
      levelSection(levels) +
      '</section>'
    );
  const groups = mindGroups.filter((group) => map.nodes.some((node) => node.group === group));
  const choice = (id: MindFilter, label: string) =>
    act('assist-mind-filter', label, {
      id,
      variant: 'ghost',
      className: 'choice',
      attrs: { 'aria-pressed': String(id === filter) },
    });
  return (
    head +
    '<p class="page-lead">Only what is stored about how you use Maxelle. A longer, brighter ray has more behind it.</p>' +
    '<div class="filters" role="group" aria-label="Show one kind">' +
    choice('all', 'All') +
    groups.map((group) => choice(group, mindGroupNames[group])).join('') +
    '</div><div class="mind-top">' +
    stage +
    panel(chosen) +
    '</div>' +
    (list.length > mindLimit
      ? `<p class="mind-note">The sphere shows the ${mindLimit} strongest. All ${list.length} are listed below.</p>`
      : '') +
    '<div class="mind-list">' +
    groups
      .map((group) => {
        const members = list.filter((node) => node.group === group);
        return members.length
          ? `<section aria-labelledby="mind-${group}"><h2 id="mind-${group}">${mindGroupNames[group]}</h2><ul>${members.map((node) => row(node, node === chosen)).join('')}</ul></section>`
          : '';
      })
      .join('') +
    '</div>' +
    levelSection(levels) +
    '</section>'
  );
}
