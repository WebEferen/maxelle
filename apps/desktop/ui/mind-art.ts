/** The page side of the sphere: one canvas, pointer input, and drawing only while it is seen. */
import type { MindGroup, MindLink, MindNode } from '@maxelle/core';
import {
  createSphereRenderer,
  createSphereView,
  dragSphere,
  faceSphere,
  hitSphere,
  layoutSphere,
  placeLabels,
  projectPoint,
  sphereVertices,
  stepSphere,
  stride,
  zoomSphere,
  type Layout,
  type Size,
  type SphereRenderer,
} from './mind-sphere.js';

export interface MindShown {
  nodes: MindNode[];
  links: MindLink[];
  selected: string;
}

const gathering = 1.8;

export function createMindArt(select: (id: string) => void) {
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const zoomKey = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl';
  let canvas: HTMLCanvasElement | undefined;
  let gl: WebGLRenderingContext | null = null;
  let renderer: SphereRenderer | undefined;
  let flat: CanvasRenderingContext2D | null = null;
  let host: HTMLElement | null = null;
  let shown: MindShown = { nodes: [], links: [], selected: '' };
  let layout: Layout = layoutSphere([]);
  let data: Float32Array = new Float32Array();
  let view = createSphereView();
  let size: Size = { width: 0, height: 0 };
  let boxes = new Map<MindGroup, Size>();
  let hover = '';
  let began = 0;
  let last = 0;
  let frame = 0;
  let seen = true;
  let dragging = false;
  let content = '';

  const lifted = () => hover || shown.selected;
  const density = () => Math.min(window.devicePixelRatio, 2);
  const phase = () => (began ? Math.max(0, 1 - (performance.now() - began) / 1000 / gathering) : 0);

  function load() {
    data = sphereVertices(
      layout,
      { lifted: lifted(), links: shown.links },
      began && phase() ? { view: { ...view }, size } : undefined,
    );
    renderer?.load(data);
  }

  function paint() {
    if (!host || !size.width) return;
    const at = phase();
    if (renderer) renderer.draw(view, size, density(), at);
    else if (flat) {
      flat.setTransform(density(), 0, 0, density(), 0, 0);
      flat.clearRect(0, 0, size.width, size.height);
      for (let i = 0; i < data.length; i += stride) {
        const point = projectPoint({ x: data[i]!, y: data[i + 1]!, z: data[i + 2]! }, view, size);
        const side = data[i + 3]! * point.scale;
        flat.fillStyle = `rgb(255 255 255 / ${data[i + 4]! * (0.65 + point.depth * 0.3)})`;
        flat.fillRect(point.x - side / 2, point.y - side / 2, side, side);
      }
    }
    for (const label of placeLabels(layout, view, size, boxes)) {
      const element = host.querySelector<HTMLElement>(`[data-group="${label.group}"]`);
      if (!element) continue;
      element.style.transform = `translate(${Math.round(label.x)}px, ${Math.round(label.y)}px)`;
      element.style.opacity = label.shown && !at ? (label.behind ? '0.65' : '1') : '0';
    }
  }

  const awake = () => !!canvas?.isConnected && seen && !document.hidden && document.hasFocus();

  function tick(now: number) {
    frame = 0;
    if (!awake()) return void (last = 0);
    const seconds = last ? Math.min((now - last) / 1000, 0.05) : 0;
    last = now;
    const turning =
      !still.matches && !shown.selected && !hover && !dragging && shown.nodes.length > 0;
    const moving = !!renderer && !dragging && stepSphere(view, seconds, turning);
    const gather = began > 0;
    if (gather && !phase()) began = 0;
    paint();
    if (moving || gather || dragging) frame = requestAnimationFrame(tick);
    else last = 0;
  }
  const wake = () => {
    if (!frame && awake()) frame = requestAnimationFrame(tick);
  };
  /** One frame now, even without focus, then motion if there is any. */
  const redraw = () => {
    paint();
    wake();
  };

  function caption() {
    const node = shown.nodes.find((entry) => entry.id === lifted());
    const line = host?.parentElement?.querySelector('.mind-caption');
    if (line)
      line.textContent =
        node?.title ??
        (renderer && shown.nodes.length ? `Drag to turn. Pinch or ${zoomKey} scroll to zoom.` : '');
    for (const item of document.querySelectorAll('.mind-item'))
      item.toggleAttribute('data-hot', item.getAttribute('data-id') === hover);
  }
  function hovered(id: string) {
    if (id === hover) return;
    hover = id;
    if (canvas) canvas.style.cursor = id ? 'pointer' : 'grab';
    load();
    caption();
    redraw();
  }

  function measure() {
    if (!host || !canvas) return;
    size = { width: host.clientWidth, height: host.clientHeight };
    canvas.width = Math.round(size.width * density());
    canvas.height = Math.round(size.height * density());
    boxes = new Map(
      [...host.querySelectorAll<HTMLElement>('[data-group]')].map((element) => [
        element.dataset.group as MindGroup,
        { width: element.offsetWidth, height: element.offsetHeight },
      ]),
    );
  }

  function listen(target: HTMLCanvasElement) {
    const pointers = new Map<number, { x: number; y: number }>();
    let moved = 0;
    let at = 0;
    let pinch = 0;
    let gesture = 1;
    const place = (event: PointerEvent) => {
      const box = target.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    const apart = () => {
      const [a, b] = [...pointers.values()];
      return Math.hypot(a!.x - b!.x, a!.y - b!.y);
    };
    const zoom = (value: number) => {
      zoomSphere(view, value);
      redraw();
    };
    target.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      target.setPointerCapture(event.pointerId);
      pointers.set(event.pointerId, place(event));
      view.spinX = view.spinY = 0;
      view.target = undefined;
      moved = 0;
      at = event.timeStamp;
      dragging = true;
      if (pointers.size === 2) pinch = apart() / view.zoom;
      wake();
    });
    target.addEventListener('pointermove', (event) => {
      const now = place(event);
      const before = pointers.get(event.pointerId);
      if (!before) return hovered(hitSphere(layout, view, size, now.x, now.y) ?? '');
      pointers.set(event.pointerId, now);
      if (pointers.size === 2) return zoom(apart() / pinch);
      moved += Math.abs(now.x - before.x) + Math.abs(now.y - before.y);
      // The flat picture stands still.
      if (renderer)
        dragSphere(view, now.x - before.x, now.y - before.y, (event.timeStamp - at) / 1000);
      at = event.timeStamp;
    });
    const up = (event: PointerEvent) => {
      if (!pointers.delete(event.pointerId) || pointers.size) return;
      dragging = false;
      // A pointer that rested before it let go leaves no spin behind.
      if (still.matches || event.timeStamp - at > 80) view.spinX = view.spinY = 0;
      if (event.type === 'pointerup' && moved < 6) {
        const { x, y } = place(event);
        const id = hitSphere(layout, view, size, x, y, event.pointerType === 'mouse' ? 16 : 26);
        if (id) select(id);
      }
      wake();
    };
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
    target.addEventListener('pointerleave', () => hovered(''));
    // Without a modifier the wheel keeps scrolling the page.
    target.addEventListener(
      'wheel',
      (event) => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        zoom(view.zoom * Math.exp(-event.deltaY * 0.01));
      },
      { passive: false },
    );
    // WebKit reports a trackpad pinch this way.
    for (const type of ['gesturestart', 'gesturechange'])
      target.addEventListener(type, (event) => {
        event.preventDefault();
        if (type === 'gesturestart') gesture = view.zoom;
        else zoom(gesture * (event as Event & { scale: number }).scale);
      });
  }

  const resized = new ResizeObserver(() => {
    measure();
    load();
    redraw();
  });
  const visible = new IntersectionObserver((entries) => {
    seen = entries.at(-1)?.isIntersecting ?? false;
    wake();
  });

  function boot() {
    canvas = document.createElement('canvas');
    canvas.className = 'mind-canvas';
    gl = canvas.getContext('webgl', { antialias: false, premultipliedAlpha: true });
    renderer = gl ? createSphereRenderer(gl) : undefined;
    flat = renderer ? null : canvas.getContext('2d');
    canvas.addEventListener('webglcontextlost', (event) => event.preventDefault());
    canvas.addEventListener('webglcontextrestored', () => {
      renderer = gl ? createSphereRenderer(gl) : undefined;
      load();
      redraw();
    });
    listen(canvas);
    view = createSphereView();
  }

  function leave() {
    cancelAnimationFrame(frame);
    frame = last = 0;
    resized.disconnect();
    visible.disconnect();
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    canvas?.remove();
    canvas = renderer = undefined;
    gl = flat = null;
    host = null;
    content = hover = '';
    shown = { nodes: [], links: [], selected: '' };
  }

  window.addEventListener('focus', wake);
  document.addEventListener('visibilitychange', wake);
  still.addEventListener('change', () => {
    began = 0;
    redraw();
  });
  const listed = (event: Event) =>
    event.target instanceof Element
      ? (event.target.closest<HTMLElement>('.mind-item')?.dataset.id ?? '')
      : '';
  for (const type of ['pointerover', 'focusin'])
    document.addEventListener(type, (event) => {
      if (host && event.target !== canvas) hovered(listed(event));
    });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !host || !shown.selected) return;
    if (document.querySelector('dialog[open]')) return;
    document.querySelector<HTMLElement>('[data-action="assist-mind-close"]')?.click();
  });

  /** Call after every draw of the page. */
  return (next: HTMLElement | null, latest?: () => MindShown) => {
    if (!next || !latest) return void (host && leave());
    const entering = !canvas;
    if (entering) boot();
    const now = latest();
    const key = JSON.stringify([now.nodes.map((node) => [node.id, node.strength]), now.links]);
    const turned = now.selected !== shown.selected;
    const changed = key !== content;
    content = key;
    shown = now;
    hover = '';
    if (changed) layout = layoutSphere(now.nodes);
    const moved = next !== host;
    host = next;
    // The canvas goes back in before the browser paints, so a redraw never flashes.
    if (moved || !canvas!.isConnected) {
      next.prepend(canvas!);
      resized.disconnect();
      visible.disconnect();
      resized.observe(next);
      visible.observe(next);
    }
    measure();
    const node = layout.nodes.find((entry) => entry.id === now.selected);
    if (node && (turned || changed)) faceSphere(view, node.way, still.matches || !renderer);
    if (entering && !still.matches && renderer) began = performance.now();
    load();
    caption();
    redraw();
  };
}
