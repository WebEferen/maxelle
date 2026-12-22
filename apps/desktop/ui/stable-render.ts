/**
 * The app redraws by replacing markup. This keeps focus, caret and scroll across a redraw,
 * plus typed values under [data-drafts], and marks only elements that were not on screen before with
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
    // Setting the same position again would cut a smooth scroll short.
    if (window.scrollY !== scroll) window.scrollTo(0, scroll);
  };
}

function fieldSelector(el: Element): string {
  const form = el.closest<HTMLElement>('form[id]');
  const name = el.getAttribute('name');
  if (!form || !name) return '';
  // A keyed form is a different form once its key changes, so nothing typed carries over.
  const key = form.dataset.key ? `[data-key="${CSS.escape(form.dataset.key)}"]` : '';
  return `#${CSS.escape(form.id)}${key} [name="${CSS.escape(name)}"]`;
}
function selectorOf(el: HTMLElement): string {
  if (el.id) return '#' + CSS.escape(el.id);
  if (el.dataset.focus) return `[data-focus="${CSS.escape(el.dataset.focus)}"]`;
  const item = el.tagName === 'H3' ? el.closest<HTMLElement>('[data-key]') : null;
  if (item?.dataset.key) return `[data-key="${CSS.escape(item.dataset.key)}"] h3`;
  if (el.dataset.action)
    return `[data-action="${CSS.escape(el.dataset.action)}"][data-id="${CSS.escape(el.dataset.id ?? '')}"]`;
  return fieldSelector(el);
}
function rememberFocus(root: HTMLElement) {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !root.contains(el)) return;
  const selector = selectorOf(el);
  if (!selector) return;
  const item = el.closest('.for-item');
  const index = item ? Array.from(root.querySelectorAll('.for-item')).indexOf(item) : -1;
  const caret =
    el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type === 'text')
      ? [el.selectionStart, el.selectionEnd]
      : undefined;
  return (next: HTMLElement) => {
    let target = next.querySelector<HTMLElement>(selector);
    // The focused card can disappear between two draws; stay in the list.
    if (!target && index >= 0) {
      const items = next.querySelectorAll('.for-item');
      target =
        items[Math.min(index, items.length - 1)]?.querySelector<HTMLElement>(
          '.for-actions button',
        ) ?? next.querySelector<HTMLElement>('#for-you');
    }
    target?.focus({ preventScroll: true });
    if (caret && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement))
      target.setSelectionRange(caret[0], caret[1]);
  };
}
function rememberDrafts(root: HTMLElement) {
  return Array.from(
    root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      '[data-drafts] :is(input, textarea)',
    ),
  )
    .filter(
      (field) =>
        !['checkbox', 'radio', 'hidden'].includes(field.type) && field.value !== field.defaultValue,
    )
    .map((field) => ({
      selector: fieldSelector(field),
      value: field.value,
      base: field.defaultValue,
    }))
    .filter((draft) => draft.selector);
}
