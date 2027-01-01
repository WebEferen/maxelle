import {
  chatQuery,
  documentQuery,
  projectQuery,
  matchingAgents,
  mentionQuery,
  slashQuery,
  type Agent,
} from '@maxelle/core';
import { escapeText as e } from '@maxelle/design-system';
import { agentFace } from './view-helpers.js';

export interface Choice {
  title: string;
  detail: string;
  /** Already safe markup for the picture on the left. */
  art: string;
  hint?: string;
  /** Text put in place of what was typed. */
  insert?: string;
  /** Or an entry of the composer's own menu to run. */
  command?: string;
  picked?(): void;
  /** Entries of one section stand together under its name. */
  section?: string;
}

function agentChoice(agent: Agent, members: readonly string[]): Choice {
  return {
    title: agent.name,
    detail: agent.role,
    art: '<img src="' + agentFace(agent.id) + '" alt="">',
    hint: members.includes(agent.id) ? '' : 'will join',
    insert: `@${agent.name} `,
  };
}

interface Sources {
  agents(): readonly Agent[];
  /** Other chats and groups that "#" can name. */
  chats(field: HTMLTextAreaElement, query: string, only?: 'document' | 'project'): Choice[];
  commands(query: string): Choice[];
  run(command: string, form: HTMLFormElement): void;
  announce(text: string): void;
}

/** The "@", "#", "&", "!" and "/" lists over a composer. One is open at a time. */
export function createMentions({ agents, chats, commands, run, announce }: Sources) {
  let open: { field: HTMLTextAreaElement; start: number; found: Choice[]; index: number } | null =
    null;

  const listOf = (field: HTMLTextAreaElement) =>
    field.form?.querySelector<HTMLElement>('.mention-list') ?? null;

  function close() {
    if (!open) return;
    const list = listOf(open.field);
    if (list) list.hidden = true;
    open.field.removeAttribute('aria-activedescendant');
    open = null;
  }

  function draw() {
    const list = open && listOf(open.field);
    if (!open || !list) return;
    const found = open.found;
    list.innerHTML = found
      .map((choice, index) => {
        const option = `<div role="option" class="mention-option" id="${e(list.id + '-' + index)}" data-index="${index}" aria-selected="${index === open?.index}">${choice.art}<span><strong>${e(choice.title)}</strong><small>${e(choice.detail)}</small></span>${choice.hint ? `<em>${e(choice.hint)}</em>` : ''}</div>`;
        const { section } = choice;
        if (!section) return option;
        const starts = found[index - 1]?.section !== section;
        const ends = found[index + 1]?.section !== section;
        return (
          (starts
            ? `<div role="group" aria-label="${e(section)}"><div class="mention-head" aria-hidden="true">${e(section)}</div>`
            : '') +
          option +
          (ends ? '</div>' : '')
        );
      })
      .join('');
    list.hidden = false;
    const active = list.id + '-' + open.index;
    if (open.index < 0) open.field.removeAttribute('aria-activedescendant');
    else open.field.setAttribute('aria-activedescendant', active);
    list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }

  function suggestions(field: HTMLTextAreaElement) {
    if (field.selectionStart !== field.selectionEnd) return null;
    const project = projectQuery(field.value, field.selectionStart);
    const named = project ? chats(field, project.query, 'project') : [];
    // "&maxelle and #Plan" goes on to the list of chats.
    if (project && named.length)
      return { start: project.start, found: named, ...(project.query ? {} : { bare: true }) };
    const chat = chatQuery(field.value, field.selectionStart);
    if (chat) return { start: chat.start, found: chats(field, chat.query) };
    const paper = documentQuery(field.value, field.selectionStart);
    if (paper) {
      const found = chats(field, paper.query, 'document');
      return { start: paper.start, found, ...(paper.query ? {} : { bare: true }) };
    }
    // The instruction of an automation names chats only.
    if (field.name === 'instruction') return null;
    const command = slashQuery(field.value, field.selectionStart);
    if (command) return { start: command.start, found: commands(command.query) };
    const typed = mentionQuery(field.value, field.selectionStart);
    if (!typed) return null;
    const members = field.form?.dataset.members?.split(' ') ?? [];
    return {
      start: typed.start,
      found: matchingAgents(agents(), typed.query).map((agent) => agentChoice(agent, members)),
    };
  }

  function update(field: HTMLTextAreaElement) {
    const next = suggestions(field);
    if (!next?.found.length) return close();
    const fresh = !open;
    open = {
      field,
      ...next,
      // Enter after a lone "!" or "&" sends the message.
      index:
        'bare' in next ? -1 : fresh ? 0 : Math.max(0, Math.min(open!.index, next.found.length - 1)),
    };
    draw();
    if (fresh)
      announce(
        `${next.found.length} ${next.found.length === 1 ? 'suggestion' : 'suggestions'}. Use arrows and Enter to choose.`,
      );
  }

  function pick(index: number) {
    const choice = open?.found[index];
    if (!open || !choice) return;
    const { field, start } = open;
    close();
    choice.picked?.();
    field.setRangeText(choice.insert ?? '', start, field.selectionStart, 'end');
    field.focus();
    field.dispatchEvent(new Event('input', { bubbles: true }));
    if (choice.command && field.form) run(choice.command, field.form);
  }

  return {
    update,
    close,
    /** The list was loaded or changed while it is open. */
    refresh() {
      if (open) update(open.field);
    },
    /** True when the key belonged to the picker and must not reach anything else. */
    keydown(event: KeyboardEvent): boolean {
      if (!open || event.target !== open.field || event.isComposing) return false;
      const count = open.found.length;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const from = open.index < 0 && event.key === 'ArrowUp' ? count : open.index;
        open.index = (from + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
        draw();
      } else if (open.index < 0 && (event.key === 'Enter' || event.key === 'Tab')) {
        close();
        return false;
      } else if (
        (event.key === 'Enter' && !event.shiftKey) ||
        (event.key === 'Tab' && !event.shiftKey)
      )
        pick(open.index);
      else if (event.key === 'Escape') close();
      else return false;
      event.preventDefault();
      return true;
    },
    install(root: Document) {
      // Keeps the caret in the field while an option is pressed.
      root.addEventListener('mousedown', (event) => {
        if (event.target instanceof Element && event.target.closest('.mention-list'))
          event.preventDefault();
      });
      root.addEventListener('click', (event) => {
        const option =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>('.mention-option')
            : null;
        if (option) pick(Number(option.dataset.index));
      });
      root.addEventListener('focusout', (event) => {
        if (open && event.target === open.field) close();
      });
    },
  };
}
