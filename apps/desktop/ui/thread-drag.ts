import { edgeScroll, startsDrag } from './drag-math.js';

export interface ThreadDragHost {
  /** Opens a folded group and redraws. */
  expand(groupId: string): void;
  move(roomId: string, groupId: string): void;
}

interface Drag {
  id: string;
  from: string;
  x: number;
  y: number;
  ghost: HTMLElement | null;
  target: HTMLElement | null;
  hover: ReturnType<typeof setTimeout> | undefined;
  frame: number;
}

/**
 * Pointer events, because HTML5 drag and drop is unreliable in the desktop web view. Mouse and
 * pen only: touch keeps scrolling, and "Move to group" in the row menu serves it and keyboards.
 */
export function installThreadDrag(host: ThreadDragHost) {
  let drag: Drag | null = null;

  const row = (id: string) =>
    document.querySelector<HTMLElement>(`.log-entry[data-id="${CSS.escape(id)}"]`)?.parentElement;

  function retarget() {
    if (!drag?.ghost) return;
    const zone =
      document.elementFromPoint(drag.x, drag.y)?.closest<HTMLElement>('[data-group-id]') ?? null;
    const target = zone && zone.dataset.groupId !== drag.from ? zone : null;
    row(drag.id)?.classList.add('is-dragging');
    document.querySelector('.log-list')?.classList.add('is-dragging-list');
    if (target === drag.target) return;
    drag.target?.classList.remove('is-drop');
    clearTimeout(drag.hover);
    drag.target = target;
    target?.classList.add('is-drop');
    const folded = target?.querySelector('.thread-group-toggle[aria-expanded="false"]');
    if (folded) {
      const id = target!.dataset.groupId!;
      drag.hover = setTimeout(() => {
        host.expand(id);
        if (drag) drag.target = null;
        retarget();
      }, 600);
    }
  }

  function tick() {
    if (!drag?.ghost) return;
    const step = edgeScroll(drag.y, window.innerHeight);
    if (step) {
      window.scrollBy(0, step);
      retarget();
    }
    drag.frame = requestAnimationFrame(tick);
  }

  function end() {
    const done = drag;
    drag = null;
    if (!done) return;
    clearTimeout(done.hover);
    cancelAnimationFrame(done.frame);
    done.ghost?.remove();
    done.target?.classList.remove('is-drop');
    row(done.id)?.classList.remove('is-dragging');
    document.querySelector('.log-list')?.classList.remove('is-dragging-list');
    document.body.classList.remove('is-dragging-thread');
  }

  /** The click that follows a drag must not open the row. */
  function swallowClick() {
    const stop = (event: Event) => event.stopPropagation();
    window.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0);
  }

  document.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.pointerType === 'touch') return;
    const entry =
      event.target instanceof Element ? event.target.closest<HTMLElement>('.log-entry') : null;
    // Without a group there is nowhere to drop.
    if (!entry?.dataset.id || !document.querySelector('.thread-group')) return;
    drag = {
      id: entry.dataset.id,
      from: entry.closest<HTMLElement>('[data-group-id]')?.dataset.groupId ?? '',
      x: event.clientX,
      y: event.clientY,
      ghost: null,
      target: null,
      hover: undefined,
      frame: 0,
    };
  });
  document.addEventListener('pointermove', (event) => {
    if (!drag) return;
    if (!drag.ghost) {
      if (!startsDrag(event.clientX - drag.x, event.clientY - drag.y)) return;
      drag.ghost = document.createElement('div');
      drag.ghost.className = 'drag-ghost';
      drag.ghost.setAttribute('aria-hidden', 'true');
      drag.ghost.textContent = row(drag.id)?.querySelector('strong')?.textContent ?? '';
      document.body.append(drag.ghost);
      document.body.classList.add('is-dragging-thread');
      drag.frame = requestAnimationFrame(tick);
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
    drag.ghost.style.translate = `${drag.x + 12}px ${drag.y + 8}px`;
    retarget();
  });
  document.addEventListener('pointerup', () => {
    if (!drag?.ghost) return end();
    const { id, target } = drag;
    end();
    swallowClick();
    if (target) host.move(id, target.dataset.groupId ?? '');
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && drag?.ghost) {
      event.preventDefault();
      end();
      // The button is still down, so its release still produces a click.
      document.addEventListener('pointerup', swallowClick, { once: true });
    }
  });
  document.addEventListener('pointercancel', end);
  window.addEventListener('blur', end);
}
