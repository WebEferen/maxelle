const quoted = (value: string) => '"' + value.replace(/["\\]/g, '\\$&') + '"';

/** A selector that finds the same control again after the page is rendered anew. */
export function focusSelector(element: Element | null): string {
  if (!(element instanceof HTMLElement)) return '';
  if (element.id) return '[id=' + quoted(element.id) + ']';
  const { action, id } = element.dataset;
  if (!action) return '';
  return `[data-action=${quoted(action)}]` + (id === undefined ? '' : `[data-id=${quoted(id)}]`);
}

export function restoreFocus(root: ParentNode, selector: string): boolean {
  const target = selector ? root.querySelector<HTMLElement>(selector) : null;
  target?.focus({ preventScroll: true });
  return !!target;
}
