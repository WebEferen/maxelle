/** Native title tooltips stay put after a click or a redraw, and cover an open menu. */
const held = 'tip';

function hostOf(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>('[title], [data-tip]') : null;
}

function stash(el: HTMLElement): void {
  const title = el.getAttribute('title');
  if (!title) return;
  el.dataset[held] = title;
  el.removeAttribute('title');
}

function restore(el: HTMLElement): void {
  if (el.getAttribute('aria-expanded') === 'true') return;
  const title = el.dataset[held];
  if (!title || el.hasAttribute('title')) return;
  el.setAttribute('title', title);
  delete el.dataset[held];
}

function stashOpenMenus(root: ParentNode): void {
  for (const trigger of root.querySelectorAll<HTMLElement>(
    '[data-jx-trigger][aria-expanded="true"]',
  ))
    stash(trigger);
}

function stashTree(root: ParentNode): void {
  for (const el of root.querySelectorAll<HTMLElement>('[title]')) stash(el);
}

/**
 * A redraw replaces the pressed control with a new one that has its title back, for example Send
 * becoming Stop under the pointer. While the pointer has not moved since the press, hide it again.
 */
let pressedAt: { x: number; y: number } | null = null;

export function tipsRedrawn(doc: Document = document): void {
  if (!pressedAt || typeof doc.elementFromPoint !== 'function') return;
  const under = doc.elementFromPoint(pressedAt.x, pressedAt.y);
  const el = under ? hostOf(under) : null;
  if (el) stash(el);
}

/** Hide hover titles on press, send and menu open; put them back when the pointer leaves. */
export function installTips(root: Document | HTMLElement = document): void {
  root.addEventListener(
    'pointerdown',
    (event) => {
      const point = event as PointerEvent;
      if (typeof point.clientX === 'number' && point.isPrimary !== false)
        pressedAt = { x: point.clientX, y: point.clientY };
      const el = hostOf(event.target);
      if (el) stash(el);
    },
    true,
  );
  root.addEventListener(
    'pointermove',
    (event) => {
      const point = event as PointerEvent;
      if (!pressedAt || typeof point.clientX !== 'number') return;
      if (point.clientX !== pressedAt.x || point.clientY !== pressedAt.y) pressedAt = null;
    },
    true,
  );
  root.addEventListener(
    'click',
    (event) => {
      const el = hostOf(event.target);
      if (el) stash(el);
      queueMicrotask(() =>
        stashOpenMenus(root instanceof Document ? root : (root.ownerDocument ?? root)),
      );
    },
    true,
  );
  root.addEventListener(
    'submit',
    (event) => {
      if (event.target instanceof HTMLElement) stashTree(event.target);
    },
    true,
  );
  root.addEventListener('pointerout', (event) => {
    if (!(event instanceof PointerEvent) || !(event.target instanceof Element)) return;
    const el = event.target.closest<HTMLElement>('[data-tip]');
    if (!el) return;
    const next = event.relatedTarget;
    if (next instanceof Node && el.contains(next)) return;
    restore(el);
  });
  root.addEventListener('focusout', (event) => {
    if (!(event instanceof FocusEvent) || !(event.target instanceof Element)) return;
    const el = event.target.closest<HTMLElement>('[data-tip]');
    if (!el) return;
    const next = event.relatedTarget;
    if (next instanceof Node && el.contains(next)) return;
    restore(el);
  });
}
