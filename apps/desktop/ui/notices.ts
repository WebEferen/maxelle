import { avatar, escapeText, icon } from './view-helpers.js';

export type NoticeKind = 'done' | 'info' | 'error';
export interface Notice {
  kind: NoticeKind | 'reply';
  text: string;
  /** The conversation it opens. */
  openId?: string;
  from?: { agentId: string; name: string; title: string };
}

const lasts = { done: 4500, info: 6000, reply: 8000, error: 12000 };
const most = 3;
const key = (n: Notice) => JSON.stringify([n.kind, n.text, n.openId, n.from?.title]);

/** Newest first. The same news twice moves to the front instead of piling up. */
export function stacked<T extends Notice>(list: readonly T[], next: T): T[] {
  const room = (n: Notice) => n.openId && n.openId === next.openId;
  // The card with the reply already says that its task is finished.
  if (next.kind === 'done' && list.some((n) => n.kind === 'reply' && room(n))) return [...list];
  const kept = list.filter(
    (n) => key(n) !== key(next) && !(next.kind === 'reply' && n.kind === 'reply' && room(n)),
  );
  return [next, ...kept].slice(0, most);
}

export function noticeHtml(n: Notice): string {
  const close = `<button type="button" class="toast-close" aria-label="Dismiss">${icon('close')}</button>`;
  const open = n.openId ? `data-action="thread-open" data-id="${escapeText(n.openId)}"` : '';
  if (n.from)
    return `<button type="button" class="toast-reply" ${open}>${avatar({ id: n.from.agentId })}<span><span class="toast-head"><strong>${escapeText(n.from.name)}</strong> <span>${escapeText(n.from.title)}</span></span><span class="toast-text">${escapeText(n.text)}</span></span></button>${close}`;
  const mark =
    n.kind === 'done'
      ? `<span class="toast-mark" aria-hidden="true">${icon('check')}</span>`
      : n.kind === 'error'
        ? '<span class="toast-mark" aria-hidden="true">!</span>'
        : '';
  const link = n.openId ? `<button type="button" class="toast-open" ${open}>Open</button>` : '';
  return `${mark}<span class="toast-text">${escapeText(n.text)}</span>${link}${close}`;
}

interface Card extends Notice {
  element: HTMLElement;
  left: number;
  since: number;
  timer?: ReturnType<typeof setTimeout>;
}

/** Up to three cards at the top of the window, the newest in front. */
export function createNotices(root: HTMLElement): (notice: Notice) => void {
  let cards: Card[] = [];
  let open = false;

  function layout(): void {
    let below = 0;
    cards.forEach((card, at) => {
      card.element.style.setProperty('--at', String(at));
      card.element.style.setProperty('--y', (open ? below : at * 9) + 'px');
      below += card.element.offsetHeight + 8;
    });
    root.toggleAttribute('data-open', open);
  }
  function wait(card: Card): void {
    clearTimeout(card.timer);
    if (open) return;
    card.since = Date.now();
    card.timer = setTimeout(() => drop(card), card.left);
  }
  function drop(card: Card): void {
    if (!cards.includes(card)) return;
    clearTimeout(card.timer);
    cards = cards.filter((other) => other !== card);
    const { element } = card;
    if (element.contains(document.activeElement))
      (cards[0]?.element.querySelector('button') ?? null)?.focus();
    element.setAttribute('data-leaving', '');
    element.inert = true;
    setTimeout(() => element.remove(), 220);
    if (!cards.length) open = false;
    layout();
  }
  function hold(value: boolean): void {
    if (open === value) return;
    open = value;
    for (const card of cards) {
      if (!open) wait(card);
      else {
        clearTimeout(card.timer);
        card.left = Math.max(2000, card.left - (Date.now() - card.since));
      }
    }
    layout();
  }
  const focused = () => root.contains(document.activeElement);

  root.addEventListener('pointerover', () => hold(true));
  root.addEventListener('pointerout', (event) => {
    if (!(event.relatedTarget instanceof Node && root.contains(event.relatedTarget)))
      hold(focused());
  });
  root.addEventListener('focusin', () => hold(true));
  root.addEventListener('focusout', (event) => {
    if (!(event.relatedTarget instanceof Node && root.contains(event.relatedTarget))) hold(false);
  });

  const cardOf = (target: EventTarget | null) =>
    target instanceof Node ? cards.find((card) => card.element.contains(target)) : undefined;
  root.addEventListener('click', (event) => {
    const card = cardOf(event.target);
    const button = event.target instanceof Element ? event.target.closest('button') : null;
    // The click still has to reach the handler that opens the conversation.
    if (card && button) queueMicrotask(() => drop(card));
  });
  root.addEventListener('keydown', (event) => {
    const card = cardOf(event.target);
    if (event.key !== 'Escape' || !card) return;
    event.stopPropagation();
    drop(card);
  });

  let drag: { card: Card; id: number; x: number; y: number; moved: boolean } | undefined;
  root.addEventListener('pointerdown', (event) => {
    const card = cardOf(event.target);
    if (card && !event.button)
      drag = { card, id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
  });
  root.addEventListener('pointermove', (event) => {
    if (event.pointerId !== drag?.id) return;
    const x = event.clientX - drag.x;
    const y = Math.min(0, event.clientY - drag.y);
    if (!drag.moved && Math.hypot(x, y) < 8) return;
    drag.moved = true;
    drag.card.element.setPointerCapture(event.pointerId);
    drag.card.element.setAttribute('data-dragged', '');
    drag.card.element.style.setProperty('--swipe', `${x}px ${y}px`);
  });
  const end = (event: PointerEvent) => {
    if (event.pointerId !== drag?.id) return;
    const { card, x, y, moved } = drag;
    drag = undefined;
    if (!moved) return;
    card.element.removeAttribute('data-dragged');
    if (Math.abs(event.clientX - x) > 70 || y - event.clientY > 34) return drop(card);
    card.element.style.removeProperty('--swipe');
  };
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);

  return (notice) => {
    const element = document.createElement('div');
    element.className = 'toast';
    element.dataset.kind = notice.kind;
    if (notice.kind === 'error') element.setAttribute('role', 'alert');
    const next: Card = { ...notice, element, left: lasts[notice.kind], since: Date.now() };
    const before = cards;
    cards = stacked(before, next);
    if (!cards.includes(next)) return;
    for (const card of before)
      if (!cards.includes(card)) {
        clearTimeout(card.timer);
        card.element.remove();
      }
    root.prepend(element);
    element.innerHTML = noticeHtml(notice);
    wait(next);
    layout();
  };
}
