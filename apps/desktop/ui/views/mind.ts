import {
  mindGroupNames,
  mindGroups,
  mindLimit,
  type MindGroup,
  type MindMap,
  type MindNode,
} from '@maxelle/core';
import { escapeText as e, titleBlock } from '@maxelle/design-system';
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

export function mindPage(map: MindMap, { filter, selected, from }: MindOptions): string {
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
    '</div></section>'
  );
}
