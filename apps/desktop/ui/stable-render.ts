/**
 * The app redraws by replacing markup. This keeps focus, caret, unsaved field values and
 * scroll across a redraw, and marks only elements that were not on screen before with
 * data-enter, so entry transitions never replay.
 */
export function createPainter(root: HTMLElement) {
  let last = '';
  return (html: string, background = false): void => {
    if (background && html === last) return;
    last = html;
    const keys = new Set(
      Array.from(root.querySelectorAll<HTMLElement>('[data-key]'), (el) => el.dataset.key),
    );
    const focus = rememberFocus(root);
    const drafts = rememberDrafts(root);
    const scroll = window.scrollY;
    root.innerHTML = html;
    for (const el of root.querySelectorAll<HTMLElement>('[data-key]'))
      if (!keys.has(el.dataset.key)) el.setAttribute('data-enter', '');
    for (const draft of drafts) {
      const field = root.querySelector<HTMLInputElement>(draft.selector);
      // A changed default means the saved value moved on, so the draft is stale.
      if (field && field.defaultValue === draft.base) field.value = draft.value;
    }
    focus?.(root);
    window.scrollTo(0, scroll);
  };
}

function fieldSelector(el: Element): string {
  const form = el.closest('form[id]');
  const name = el.getAttribute('name');
  return form && name ? `#${CSS.escape(form.id)} [name="${CSS.escape(name)}"]` : '';
}
function selectorOf(el: HTMLElement): string {
  if (el.id) return '#' + CSS.escape(el.id);
  if (el.dataset.focus) return `[data-focus="${CSS.escape(el.dataset.focus)}"]`;
  if (el.dataset.action)
    return `[data-action="${CSS.escape(el.dataset.action)}"][data-id="${CSS.escape(el.dataset.id ?? '')}"]`;
  return fieldSelector(el);
}
function rememberFocus(root: HTMLElement) {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !root.contains(el)) return;
  const selector = selectorOf(el);
  if (!selector) return;
  const caret =
    el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type === 'text')
      ? [el.selectionStart, el.selectionEnd]
      : undefined;
  return (next: HTMLElement) => {
    const target = next.querySelector<HTMLElement>(selector);
    target?.focus({ preventScroll: true });
    if (caret && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement))
      target.setSelectionRange(caret[0], caret[1]);
  };
}
function rememberDrafts(root: HTMLElement) {
  return Array.from(
    root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('form[id] input, textarea'),
  )
    .filter(
      (field) =>
        !['password', 'checkbox', 'radio', 'hidden'].includes(field.type) &&
        field.value !== field.defaultValue,
    )
    .map((field) => ({
      selector: fieldSelector(field),
      value: field.value,
      base: field.defaultValue,
    }))
    .filter((draft) => draft.selector);
}
