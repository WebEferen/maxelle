import { nearest, springAt, stepSpring, stretchAt } from './spring.js';

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const ease = 'cubic-bezier(0.32, 0.08, 0.24, 1)';

/** A drag ends with a click the browser aims at whatever is under the pointer. Drops that one. */
function dropNextClick(): void {
  const drop = (event: MouseEvent) => {
    if (!event.isTrusted) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener('click', drop, true);
  setTimeout(() => window.removeEventListener('click', drop, true));
}

/**
 * The glass over the current menu item. It slides between items, and while the button is held it
 * follows the pointer; the item under it opens on release.
 */
export function createDockGlass() {
  const x = springAt(0);
  const y = springAt(0);
  const width = springAt(0);
  const height = springAt(0);
  const lift = springAt(1);
  let dock: HTMLElement | null = null;
  let lens: HTMLElement | null = null;
  let frame = 0;
  let before = 0;
  let hold: { id: number; x: number; y: number; timer: number; active: boolean } | undefined;

  const links = () => [
    ...(dock?.querySelectorAll<HTMLElement>('.dock-navigation .dock-link') ?? []),
  ];
  const boxOf = (link: HTMLElement) => {
    const outer = dock?.getBoundingClientRect() ?? new DOMRect();
    const box = link.getBoundingClientRect();
    return {
      x: box.left - outer.left - (dock?.clientLeft ?? 0) + box.width / 2,
      y: box.top - outer.top - (dock?.clientTop ?? 0) + box.height / 2,
      width: box.width,
      height: box.height,
    };
  };
  const mark = (under?: HTMLElement) => {
    for (const link of links()) link.toggleAttribute('data-under', link === under);
  };

  function show() {
    if (!lens) return;
    const along = Math.abs(y.speed) >= Math.abs(x.speed);
    const stretch = stretchAt(along ? y.speed : x.speed);
    const long = lift.value * stretch;
    const thin = lift.value / Math.sqrt(stretch);
    lens.style.width = width.value + 'px';
    lens.style.height = height.value + 'px';
    lens.style.transform =
      `translate(${x.value - width.value / 2}px, ${y.value - height.value / 2}px) ` +
      `scale(${along ? thin : long}, ${along ? long : thin})`;
  }
  function run(now: number) {
    const seconds = Math.max(0, (now - before) / 1000);
    before = now;
    // While held the drop keeps up with the pointer; let go, it swims.
    const stiffness = hold?.active ? 900 : 340;
    const damping = hold?.active ? 52 : 27;
    const moving = [
      stepSpring(x, seconds, stiffness, damping),
      stepSpring(y, seconds, stiffness, damping),
      stepSpring(width, seconds),
      stepSpring(height, seconds),
      stepLift(seconds),
    ].some(Boolean);
    show();
    frame = moving ? requestAnimationFrame(run) : 0;
  }
  // Scaled up, because a spring rests within a twentieth of a pixel.
  function stepLift(seconds: number) {
    const scaled = { value: lift.value * 100, speed: lift.speed * 100, target: lift.target * 100 };
    const moving = stepSpring(scaled, seconds, 380, 22);
    lift.value = scaled.value / 100;
    lift.speed = scaled.speed / 100;
    return moving;
  }
  function wake() {
    if (frame) return;
    before = performance.now();
    frame = requestAnimationFrame(run);
  }
  function aim(box: ReturnType<typeof boxOf>, jump = false) {
    for (const [spring, value] of [
      [x, box.x],
      [y, box.y],
      [width, box.width],
      [height, box.height],
    ] as const) {
      spring.target = value;
      if (jump) Object.assign(spring, springAt(value));
    }
    if (jump) show();
    wake();
  }
  function rest(jump = false) {
    const current = links().find((link) => link.hasAttribute('aria-current'));
    if (current) aim(boxOf(current), jump || calm());
  }

  function follow(event: PointerEvent) {
    const items = links();
    if (!dock || !items.length) return;
    const boxes = items.map(boxOf);
    const outer = dock.getBoundingClientRect();
    const upright = Math.abs(boxes[0].y - boxes[boxes.length - 1].y) > 4;
    const axis = upright ? 'y' : 'x';
    const centres = boxes.map((box) => box[axis]);
    const at = upright ? event.clientY - outer.top : event.clientX - outer.left;
    const index = nearest(centres, at);
    const kept = Math.min(Math.max(at, centres[0]), centres[centres.length - 1]);
    aim({ ...boxes[index], [axis]: kept }, calm());
    mark(items[index]);
    return items[index];
  }
  function engage(event: PointerEvent) {
    if (!hold || hold.active) return;
    hold.active = true;
    lift.target = 1.14;
    dock?.setAttribute('data-held', '');
    follow(event);
  }
  function release() {
    if (!hold) return;
    clearTimeout(hold.timer);
    hold = undefined;
    lift.target = 1;
    dock?.removeAttribute('data-held');
    mark();
    wake();
  }

  document.addEventListener('pointerdown', (event) => {
    if (event.button || !event.isPrimary || !(event.target instanceof Element)) return;
    if (!event.target.closest('.dock-navigation .dock-link')) return;
    release();
    hold = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      timer: window.setTimeout(() => engage(event), 180),
      active: false,
    };
  });
  document.addEventListener('pointermove', (event) => {
    if (event.pointerId !== hold?.id) return;
    if (hold.active) follow(event);
    else if (Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 6) engage(event);
  });
  document.addEventListener('pointerup', (event) => {
    if (event.pointerId !== hold?.id) return;
    const chosen = hold.active ? follow(event) : undefined;
    release();
    if (!chosen) return;
    dropNextClick();
    // The button for more pages opens even while it stands for the open page.
    if (chosen.hasAttribute('aria-current') && !chosen.hasAttribute('aria-expanded')) rest();
    // A detail of 1 marks it as a pointer click, so focus moves to the page, as after a tap.
    else {
      chosen.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      rest();
    }
  });
  const cancel = () => {
    if (!hold) return;
    release();
    rest();
  };
  document.addEventListener('pointercancel', cancel);
  window.addEventListener('blur', cancel);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !hold?.active) return;
    dropNextClick();
    cancel();
  });

  let size = '';
  const sizeOf = (element: HTMLElement) => element.clientWidth + 'x' + element.clientHeight;
  // Observing reports once right away. Only a real change may cut a slide short.
  const resized = new ResizeObserver(() => {
    if (!dock || sizeOf(dock) === size) return;
    size = sizeOf(dock);
    if (!hold?.active) rest(true);
  });
  /** Call after every draw: the markup is new, the motion goes on from where it was. */
  return (root: ParentNode): void => {
    const next = root.querySelector<HTMLElement>('.workspace-dock');
    if (next !== dock) {
      resized.disconnect();
      dock = next;
      lens = next?.querySelector<HTMLElement>('.dock-lens') ?? null;
      if (next) resized.observe(next);
    }
    if (!dock) {
      size = '';
      return;
    }
    const jump = sizeOf(dock) !== size;
    size = sizeOf(dock);
    if (hold?.active) dock.setAttribute('data-held', '');
    else rest(jump);
    show();
  };
}

let finish: (() => void) | undefined;
let reveal: (() => void) | undefined;
/** Call after every draw: a page redrawn mid-bubble keeps its place in the animation. */
export const bubbleRedrawn = (): void => reveal?.();

/**
 * Swaps pages inside a bubble that grows out of the menu item. `draw` replaces the content at
 * once, so nothing waits for the animation; the old content is only a picture on its way out.
 */
export function bubbleTo(origin: DOMRect, draw: () => void): void {
  finish?.();
  const old = document.querySelector<HTMLElement>('#app .workspace-content');
  const box = old?.getBoundingClientRect();
  draw();
  const fresh = document.querySelector<HTMLElement>('#app .workspace-content');
  if (!old || !box || !fresh || old === fresh || calm()) return;
  fresh.firstElementChild?.classList.remove('motion-page');

  const stage = document.createElement('div');
  stage.className = 'bubble-stage';
  stage.inert = true;
  stage.setAttribute('aria-hidden', 'true');
  Object.assign(old.style, {
    position: 'absolute',
    margin: '0',
    left: box.left + 'px',
    top: box.top + 'px',
    width: box.width + 'px',
    height: box.height + 'px',
  });
  const rim = document.createElement('div');
  rim.className = 'bubble-rim';
  stage.append(old, rim);
  document.body.append(stage);

  const x = origin.left + origin.width / 2;
  const y = origin.top + origin.height / 2;
  const { innerWidth, innerHeight } = window;
  const reach = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) + 40;
  const start = origin.width / 2;
  const here = fresh.getBoundingClientRect();
  const circle = (radius: number) => `circle(${radius}px at ${x - here.left}px ${y - here.top}px)`;
  const outside = (radius: number) =>
    `path(evenodd, "M0 0H${innerWidth}V${innerHeight}H0Z` +
    `M${x - radius} ${y}a${radius} ${radius} 0 1 0 ${radius * 2} 0a${radius} ${radius} 0 1 0 ${-radius * 2} 0Z")`;
  Object.assign(rim.style, {
    left: x - reach + 'px',
    top: y - reach + 'px',
    width: reach * 2 + 'px',
    height: reach * 2 + 'px',
  });
  const timing = { duration: 640, easing: ease, fill: 'both' } as const;
  const view = document.createElement('div');
  view.className = 'bubble-old';
  old.replaceWith(view);
  view.append(old);
  const show = (page: HTMLElement) =>
    page.animate([{ clipPath: circle(start) }, { clipPath: circle(reach) }], timing);
  let page = fresh;
  let shown = show(page);
  const moves = [
    view.animate([{ clipPath: outside(start) }, { clipPath: outside(reach) }], timing),
    rim.animate(
      [
        { transform: `scale(${start / reach})`, opacity: 1 },
        { opacity: 0.9, offset: 0.7 },
        { transform: 'scale(1)', opacity: 0 },
      ],
      timing,
    ),
  ];
  reveal = () => {
    const next = document.querySelector<HTMLElement>('#app .workspace-content');
    if (!next || next === page) return;
    const time = shown.currentTime;
    page = next;
    shown = show(page);
    shown.currentTime = time;
  };
  const end = () => {
    for (const move of [shown, ...moves]) move.cancel();
    reveal = undefined;
    stage.remove();
    if (finish === end) finish = undefined;
  };
  finish = end;
  moves[0].finished.then(end, () => {});
}

/** Lets a switch be dragged as well as tapped. */
export function installSwitches(): void {
  let drag:
    | { id: number; from: number; input: HTMLInputElement; track: HTMLElement; moved: boolean }
    | undefined;
  const travel = (track: HTMLElement) =>
    parseFloat(getComputedStyle(track).getPropertyValue('--jx-toggle-travel')) || 16;
  document.addEventListener('pointerdown', (event) => {
    if (event.button || !(event.target instanceof Element)) return;
    const track = event.target.closest<HTMLElement>('.jx-toggle__track');
    const input = track?.previousElementSibling;
    if (!track || !(input instanceof HTMLInputElement) || input.disabled) return;
    drag = { id: event.pointerId, from: event.clientX, input, track, moved: false };
  });
  document.addEventListener('pointermove', (event) => {
    if (event.pointerId !== drag?.id) return;
    const { from, input, track } = drag;
    if (!drag.moved && Math.abs(event.clientX - from) < 4) return;
    drag.moved = true;
    const full = travel(track);
    const at = (input.checked ? full : 0) + event.clientX - from;
    track.style.setProperty('--jx-toggle-at', Math.min(full, Math.max(0, at)) + 'px');
    track.setAttribute('data-dragged', '');
  });
  const stop = (event: PointerEvent, keep: boolean) => {
    if (event.pointerId !== drag?.id) return;
    const { input, track, moved } = drag;
    drag = undefined;
    if (!moved) return;
    const on = parseFloat(track.style.getPropertyValue('--jx-toggle-at')) > travel(track) / 2;
    track.style.removeProperty('--jx-toggle-at');
    track.removeAttribute('data-dragged');
    dropNextClick();
    if (keep && on !== input.checked) input.click();
  };
  document.addEventListener('pointerup', (event) => stop(event, true));
  document.addEventListener('pointercancel', (event) => stop(event, false));
}
