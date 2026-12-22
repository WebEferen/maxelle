/** Lets the person carry a floating element out of the way. It stays there for the session. */
export function movable(element: HTMLElement, may = () => true): void {
  let from: { x: number; y: number; left: number; top: number } | undefined;
  let offset = { x: 0, y: 0 };
  element.addEventListener('pointerdown', (event) => {
    if (
      !may() ||
      event.button ||
      (event.target instanceof Element && event.target.closest('button, a'))
    )
      return;
    const box = element.getBoundingClientRect();
    from = { x: event.clientX - offset.x, y: event.clientY - offset.y, left: 0, top: 0 };
    from.left = box.left - offset.x;
    from.top = box.top - offset.y;
    element.setPointerCapture(event.pointerId);
    element.dataset.moving = '';
  });
  element.addEventListener('pointermove', (event) => {
    if (!from) return;
    const keep = (value: number, start: number, size: number, room: number) =>
      Math.min(Math.max(value, 8 - start), room - size - 8 - start);
    offset = {
      x: keep(event.clientX - from.x, from.left, element.offsetWidth, innerWidth),
      y: keep(event.clientY - from.y, from.top, element.offsetHeight, innerHeight),
    };
    element.style.setProperty('--moved', `${offset.x}px ${offset.y}px`);
  });
  const drop = () => {
    from = undefined;
    delete element.dataset.moving;
  };
  element.addEventListener('pointerup', drop);
  element.addEventListener('pointercancel', drop);
  addEventListener('resize', () => {
    offset = { x: 0, y: 0 };
    element.style.removeProperty('--moved');
  });
}
