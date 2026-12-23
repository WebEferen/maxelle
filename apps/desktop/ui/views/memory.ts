import { assistantOf, type MemoryNote, type MemoryScope, type Workspace } from '@maxelle/core';
import { escapeText as e, field, selectField, titleBlock } from '@maxelle/design-system';
import { act, plural } from './activity.js';
import { emptyMemory } from './empty.js';

export const memoryFilters = ['all', 'user', 'agent', 'group', 'room'] as const;
export type MemoryFilter = (typeof memoryFilters)[number];
const filterNames: Record<MemoryFilter, string> = {
  all: 'All',
  user: 'Global',
  agent: 'Agents',
  group: 'Groups',
  room: 'Conversations',
};

export const scopeValue = (scope: MemoryScope) =>
  'id' in scope ? `${scope.kind}:${scope.id}` : 'user';

export function parseScope(value: string): MemoryScope {
  const [kind, ...rest] = value.split(':');
  const id = rest.join(':');
  if (kind === 'user' || kind === 'team') return { kind };
  if ((kind === 'agent' || kind === 'group' || kind === 'room') && id) return { kind, id };
  throw new Error('Choose who this note is for.');
}

function scopeName(state: Workspace, scope: MemoryScope): string {
  if (scope.kind === 'user' || scope.kind === 'team') return 'Global';
  if (scope.kind === 'group')
    return state.roomGroups?.find((group) => group.id === scope.id)?.name ?? 'Deleted group';
  if (scope.kind === 'agent')
    return state.agents.find((agent) => agent.id === scope.id)?.name ?? 'Removed agent';
  return state.rooms.find((room) => room.id === scope.id)?.title ?? 'Deleted conversation';
}

function noteRow(state: Workspace, note: MemoryNote): string {
  const guess = note.status === 'inferred';
  const short = note.text.slice(0, 60);
  return (
    `<li class="note" data-key="note:${e(note.id)}"><div class="note-text"><p>${e(note.text)}</p>` +
    `<p class="note-origin"><span class="note-scope">${e(scopeName(state, note.scope))}</span>${e(note.origin.label)}</p>` +
    (note.scope.kind === 'agent' && note.origin.kind !== 'agent'
      ? '<p class="note-hint">Not used in conversations with several agents.</p>'
      : '') +
    '</div><div class="note-actions">' +
    (guess
      ? act('assist-note-confirm', 'Confirm', { id: note.id, aria: 'Confirm: ' + short })
      : '') +
    act('assist-note-edit', 'Edit note', {
      id: note.id,
      variant: 'icon',
      pictogram: 'edit',
      aria: 'Edit: ' + short,
    }) +
    act('assist-note-delete', 'Delete note', {
      id: note.id,
      variant: 'icon',
      pictogram: 'close',
      aria: 'Delete: ' + short,
    }) +
    '</div></li>'
  );
}

export function memoryPage(state: Workspace, filter: MemoryFilter = 'all'): string {
  const { memory } = assistantOf(state);
  const shown = memory.filter(
    (note) =>
      filter === 'all' ||
      note.scope.kind === filter ||
      (filter === 'user' && note.scope.kind === 'team'),
  );
  const group = (title: string, hint: string, notes: MemoryNote[]) =>
    notes.length
      ? `<section class="note-group"><h2>${title}</h2><p class="group-hint">${hint}</p><ul>${notes.map((note) => noteRow(state, note)).join('')}</ul></section>`
      : '';
  const newest = [...shown].reverse();
  return (
    '<section class="page studio-page memory-page" data-key="page:memory">' +
    titleBlock(
      'Memory',
      '',
      '<div class="head-actions">' +
        act('assist-back', 'Activity', { variant: 'ghost', pictogram: 'left' }) +
        act('assist-note-add', 'Add note', { variant: 'primary', pictogram: 'plus' }) +
        '</div>',
    ) +
    '<p class="page-lead">What your agents keep in mind. They save notes after a conversation teaches them something, and you can add, change or delete any of them.</p>' +
    act('assist-mind', 'What Maxelle knows', {
      variant: 'ghost',
      className: 'quiet-link',
    }) +
    '<div class="filters" role="group" aria-label="Filter notes by who they are for">' +
    memoryFilters
      .map((entry) =>
        act('assist-note-filter', filterNames[entry], {
          id: entry,
          variant: 'ghost',
          className: 'choice',
          attrs: { 'aria-pressed': String(entry === filter) },
        }),
      )
      .join('') +
    `</div><p class="sr-only">${plural(shown.length, 'note')} shown</p>` +
    group(
      'Confirmed',
      'Agents can use these in their replies.',
      newest.filter((note) => note.status === 'confirmed'),
    ) +
    group(
      'Guesses',
      'Never given to an agent until you confirm them.',
      newest.filter((note) => note.status === 'inferred'),
    ) +
    (shown.length
      ? ''
      : memory.length
        ? '<div class="for-calm"><h3>No notes here</h3><p>Add something you want your team to keep in mind.</p></div>'
        : emptyMemory) +
    '</section>'
  );
}

export function noteDialog(state: Workspace, note?: MemoryNote): string {
  const options = [
    { value: 'user', label: 'Global: every agent' },
    ...state.agents.map((agent) => ({ value: 'agent:' + agent.id, label: 'Agent: ' + agent.name })),
    ...(state.roomGroups ?? []).map((group) => ({
      value: 'group:' + group.id,
      label: 'Group: ' + group.name,
    })),
    ...state.rooms.map((room) => ({
      value: 'room:' + room.id,
      label: 'Conversation: ' + room.title,
    })),
  ];
  return (
    `<form id="assist-note-form" class="stack" data-id="${e(note?.id ?? '')}">` +
    field(
      'Note',
      `<textarea name="note" rows="4" maxlength="600" required>${e(note?.text ?? '')}</textarea>`,
    ) +
    selectField('For', {
      name: 'scope',
      options,
      value: note ? scopeValue(note.scope) : 'user',
    }) +
    '<p class="small muted">A note for one agent is not used in conversations with several agents.</p>' +
    '<div class="actions"><button type="submit" class="jx-button jx-button--primary act">Save note</button></div></form>'
  );
}
