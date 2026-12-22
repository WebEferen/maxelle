import type { Agent } from '@maxelle/core';
import { escapeText as e } from '@maxelle/design-system';
import { matchingAgents, mentionQuery } from './mention-text.js';
import { agentArt } from './view-helpers.js';

/** The "@" agent picker under a composer. One is open at a time. */
export function createMentions(agents: () => readonly Agent[], announce: (text: string) => void) {
  let open: { field: HTMLTextAreaElement; start: number; found: Agent[]; index: number } | null =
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
    const members = open.field.form?.dataset.members?.split(' ') ?? [];
    list.innerHTML = open.found
      .map((agent, index) => {
        const art = ['maxelle', 'mira', 'niko'].includes(agent.id);
        return (
          '<div role="option" class="mention-option" id="' +
          e(list.id + '-' + index) +
          '" data-index="' +
          index +
          '" aria-selected="' +
          (index === open?.index) +
          '">' +
          (art
            ? '<img src="' + agentArt(agent.id) + '" alt="">'
            : '<span class="letter-portrait" aria-hidden="true">' +
              e(Array.from(agent.name)[0]) +
              '</span>') +
          '<span><strong>' +
          e(agent.name) +
          '</strong><small>' +
          e(agent.role) +
          '</small></span>' +
          (members.includes(agent.id) ? '' : '<em>will join</em>') +
          '</div>'
        );
      })
      .join('');
    list.hidden = false;
    const active = list.id + '-' + open.index;
    open.field.setAttribute('aria-activedescendant', active);
    list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }

  function update(field: HTMLTextAreaElement) {
    const typed =
      field.selectionStart === field.selectionEnd
        ? mentionQuery(field.value, field.selectionStart)
        : null;
    const found = typed ? matchingAgents(agents(), typed.query) : [];
    if (!typed || !found.length) return close();
    const fresh = !open;
    open = {
      field,
      start: typed.start,
      found,
      index: fresh ? 0 : Math.min(open!.index, found.length - 1),
    };
    draw();
    if (fresh)
      announce(
        `${found.length} ${found.length === 1 ? 'agent' : 'agents'}. Use arrows and Enter to mention.`,
      );
  }

  function pick(index: number) {
    const agent = open?.found[index];
    if (!open || !agent) return;
    const { field, start } = open;
    close();
    field.setRangeText(`@${agent.name} `, start, field.selectionStart, 'end');
    field.focus();
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  return {
    update,
    close,
    /** True when the key belonged to the picker and must not reach anything else. */
    keydown(event: KeyboardEvent): boolean {
      if (!open || event.target !== open.field || event.isComposing) return false;
      const count = open.found.length;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        open.index = (open.index + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
        draw();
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
