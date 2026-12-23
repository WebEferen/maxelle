const margin = 16;
const keptOnScreen = 80;
const limit = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/** Pan and zoom of the block canvas. The place survives redraws. */
export function createFlowCanvas(root: HTMLElement) {
  /** `x` counts from the middle, so a tree that grows stays in place. */
  let view = { x: 0, y: margin, zoom: 1 };
  const parts = () => {
    const canvas = root.querySelector<HTMLElement>('[data-canvas]');
    const world = canvas?.querySelector<HTMLElement>('.flow-world');
    return canvas && world ? { canvas, world } : undefined;
  };
  const middle = (canvas: HTMLElement, world: HTMLElement, zoom: number) =>
    (canvas.clientWidth - world.offsetWidth * zoom) / 2;
  function apply() {
    const found = parts();
    if (!found) return;
    const { canvas, world } = found;
    const { zoom } = view;
    const center = middle(canvas, world, zoom);
    const x = limit(
      center + view.x,
      keptOnScreen - world.offsetWidth * zoom,
      canvas.clientWidth - keptOnScreen,
    );
    view.x = x - center;
    view.y = limit(
      view.y,
      keptOnScreen - world.offsetHeight * zoom,
      canvas.clientHeight - keptOnScreen,
    );
    world.style.transform = `translate(${x}px, ${view.y}px) scale(${zoom})`;
  }
  const move = (x: number, y: number) => {
    view.x += x;
    view.y += y;
    apply();
  };
  function zoomBy(factor: number, at?: { x: number; y: number }) {
    const found = parts();
    if (!found) return;
    const { canvas, world } = found;
    const point = at ?? { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 };
    const zoom = limit(view.zoom * factor, 0.35, 1.6);
    const ratio = zoom / view.zoom;
    const x = middle(canvas, world, view.zoom) + view.x;
    view = {
      x: point.x - (point.x - x) * ratio - middle(canvas, world, zoom),
      y: point.y - (point.y - view.y) * ratio,
      zoom,
    };
    apply();
  }
  /** Moves as little as needed to show a block. */
  function show(target: Element, below = margin) {
    const canvas = target.closest<HTMLElement>('[data-canvas]');
    if (!canvas) return;
    const box = canvas.getBoundingClientRect();
    const item = target.getBoundingClientRect();
    const shift = (start: number, end: number, low: number, high: number) =>
      start < low ? low - start : end > high ? high - end : 0;
    move(
      shift(item.left, item.right, box.left + margin, box.right - margin),
      shift(item.top, item.bottom, box.top + margin, box.bottom - below),
    );
  }

  let drag: { id: number; x: number; y: number } | undefined;
  const inCanvas = (target: EventTarget | null) =>
    target instanceof Element ? target.closest<HTMLElement>('[data-canvas]') : null;
  root.addEventListener(
    'wheel',
    (event) => {
      const canvas = inCanvas(event.target);
      if (!canvas) return;
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        const box = canvas.getBoundingClientRect();
        zoomBy(Math.exp(-event.deltaY / 200), {
          x: event.clientX - box.left,
          y: event.clientY - box.top,
        });
      } else move(-event.deltaX, -event.deltaY);
    },
    { passive: false },
  );
  root.addEventListener('pointerdown', (event) => {
    const canvas = inCanvas(event.target);
    if (!canvas || event.button !== 0 || (event.target as Element).closest('button')) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  root.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    move(event.clientX - drag.x, event.clientY - drag.y);
    drag = { id: drag.id, x: event.clientX, y: event.clientY };
  });
  for (const type of ['pointerup', 'pointercancel'])
    root.addEventListener(type, () => (drag = undefined));
  // What gets the focus must be on screen.
  root.addEventListener('focusin', (event) => {
    const target = event.target as HTMLElement;
    if (!target.closest('.flow-zoom') && target.matches(':focus-visible')) show(target);
  });

  return {
    rendered: apply,
    reset() {
      view = { x: 0, y: margin, zoom: 1 };
    },
    reveal(id: string) {
      const node = root.querySelector(`[data-canvas] .flow-node[data-id="${CSS.escape(id)}"]`);
      // With room for the plus button under it.
      if (node) show(node, 64);
    },
    zoomIn: () => zoomBy(1.2),
    zoomOut: () => zoomBy(1 / 1.2),
    fit() {
      const found = parts();
      if (!found) return;
      const { canvas, world } = found;
      const zoom = limit(
        Math.min(
          (canvas.clientWidth - 2 * margin) / world.offsetWidth,
          (canvas.clientHeight - 2 * margin) / world.offsetHeight,
        ),
        0.35,
        1,
      );
      view = { x: 0, y: margin, zoom };
      apply();
    },
  };
}
