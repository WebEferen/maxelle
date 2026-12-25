import { createHomeArt } from '../desktop/ui/home-art.js';
import { showComputers } from './computers.js';
import { playTeam } from './team.js';
import { threadBox, threadEnds, threadPath, threadPoints } from './thread.js';

createHomeArt()(document.querySelector<HTMLElement>('.hero-art'));

const system = /Windows/.test(navigator.userAgent)
  ? 'windows'
  : /Macintosh/.test(navigator.userAgent)
    ? 'mac'
    : /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent)
      ? 'linux'
      : '';
const markYours = () =>
  document.querySelector(`[data-system="${system}"]`)?.setAttribute('data-yours', '');
markYours();

/** The newest release may be newer than this page. Without an answer the page stays as it is. */
async function refreshDownloads(): Promise<void> {
  const response = await fetch('/api/releases');
  if (response.status !== 200) return;
  const fresh = document.createElement('template');
  fresh.innerHTML = await response.text();
  for (const part of ['p', 'ul.systems']) {
    const now = fresh.content.querySelector(part);
    if (now) document.querySelector('#download > ' + part)?.replaceWith(now);
  }
  markYours();
}
refreshDownloads().catch(() => {});

const features = document.querySelector<HTMLElement>('#features');
const opener = document.querySelector<HTMLButtonElement>('#features-open');
if (features && opener) {
  const show = (on: boolean) => {
    features.hidden = !on;
    opener.setAttribute('aria-expanded', String(on));
  };
  const tip = (event: Event) => {
    const name = (event.target as Element).closest<HTMLElement>('a[data-tip]')?.dataset.tip;
    if (!name) return;
    for (const part of features.querySelectorAll('.features-tips > div'))
      part.toggleAttribute('data-shown', part.getAttribute('data-tip') === name);
  };
  opener.addEventListener('click', () => show(features.hidden));
  features.addEventListener('pointerover', tip);
  features.addEventListener('focusin', tip);
  features.addEventListener('click', (event) => {
    if ((event.target as Element).closest('a')) show(false);
  });
  document.addEventListener('click', (event) => {
    const at = event.target as Node;
    if (!features.contains(at) && !opener.contains(at)) show(false);
  });
  document.addEventListener('focusin', (event) => {
    const at = event.target as Node;
    if (!features.contains(at) && !opener.contains(at)) show(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || features.hidden) return;
    show(false);
    opener.focus();
  });
}

const film = document.querySelector<HTMLVideoElement>('video#film-video');
const toggle = document.querySelector<HTMLButtonElement>('#film-toggle');
const dialog = document.querySelector<HTMLDialogElement>('#trailer');
const trailer = document.querySelector<HTMLVideoElement>('#trailer-video');
const open = document.querySelector<HTMLButtonElement>('#trailer-open');
const still = matchMedia('(prefers-reduced-motion: reduce)');
let wanted = !still.matches;

function sync(): void {
  if (!film) return;
  if (wanted && !dialog?.open) film.play().catch(() => {});
  else film.pause();
}

function label(): void {
  if (toggle && film) toggle.textContent = film.paused ? 'Play background' : 'Pause background';
}

if (film && toggle) {
  toggle.hidden = false;
  film.addEventListener('play', label);
  film.addEventListener('pause', label);
  toggle.addEventListener('click', () => {
    wanted = film.paused;
    sync();
  });
  still.addEventListener('change', () => {
    wanted = !still.matches;
    sync();
  });
  sync();
}

if (dialog && trailer && open) {
  open.hidden = false;
  open.addEventListener('click', () => {
    dialog.showModal();
    sync();
    trailer.play().catch(() => {});
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => {
    trailer.pause();
    sync();
  });
}

const team = document.querySelector<HTMLElement>('#team');
if (team) playTeam(team, still);
const computers = document.querySelector<HTMLElement>('#computers');
if (computers) showComputers(computers, still);

const cards = [...document.querySelectorAll<HTMLElement>('.card')];
const seen = new IntersectionObserver(
  (entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue;
      target.removeAttribute('data-waiting');
      seen.unobserve(target);
    }
  },
  { threshold: 0.55 },
);
for (const card of document.querySelectorAll<HTMLElement>('.card')) {
  if (card.getBoundingClientRect().top < innerHeight / 2) continue;
  card.setAttribute('data-waiting', '');
  seen.observe(card);
}

let queued = false;
/** How far the next card has slid over each one, from 0 to 1. */
function cover(): void {
  queued = false;
  const tops = cards.map((card) => card.offsetTop);
  cards.forEach((card, index) => {
    const next = tops[index + 1];
    const covered =
      next === undefined ? 0 : (tops[index]! + card.offsetHeight - next) / card.offsetHeight;
    card.style.setProperty('--cover', Math.min(Math.max(covered, 0), 1).toFixed(3));
  });
}
addEventListener(
  'scroll',
  () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(cover);
  },
  { passive: true },
);
cover();

const thread = document.querySelector<HTMLElement>('#thread');
if (thread) drive(thread);

/** Scrolling down moves the line to the right, and its head draws what comes next. */
function drive(thread: HTMLElement): void {
  const pin = thread.querySelector<HTMLElement>('.thread-pin')!;
  const view = thread.querySelector<HTMLElement>('.thread-view')!;
  const track = thread.querySelector<HTMLElement>('.thread-track')!;
  const svg = thread.querySelector<SVGSVGElement>('.thread-line')!;
  const line = svg.querySelector('path')!;
  const head = svg.querySelector('circle')!;
  const weeks = [...thread.querySelectorAll<HTMLElement>('.told li')];
  const points = threadPoints();
  // Two turns are there before any scrolling, or as many as a narrow window holds.
  const opening = points.find((point) => point.centre > 1100)!.centre;
  let startAt = opening;
  let top = 0;
  let travel = 1;
  let edge = 0;
  let week = 0;
  let width = 0;
  let waiting = false;

  function draw(): void {
    waiting = false;
    if (!thread.hasAttribute('data-driven')) return;
    const at = Math.min(Math.max((scrollY - top) / travel, 0), 1);
    const centre = startAt + (threadEnds.end - startAt) * at;
    let next = 1;
    let high = points.length - 1;
    while (next < high) {
      const middle = (next + high) >> 1;
      if (points[middle]!.centre < centre) next = middle + 1;
      else high = middle;
    }
    const from = points[next - 1]!;
    const to = points[next]!;
    const part = Math.min(Math.max((centre - from.centre) / (to.centre - from.centre || 1), 0), 1);
    const tip = { x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part };
    // Cut the path itself: WebKit paints stray pieces ahead of a dash this long.
    line.setAttribute('d', threadPath(points.slice(0, next), tip));
    head.setAttribute('cx', String(tip.x));
    head.setAttribute('cy', String(tip.y));
    const shift = at * travel;
    track.style.transform = `translate3d(${-shift}px, 0, 0)`;
    weeks.forEach((entry, index) =>
      entry.toggleAttribute('data-here', edge + index * week - shift < width * 0.8),
    );
  }
  function measure(): void {
    const on = !still.matches;
    thread.toggleAttribute('data-driven', on);
    if (!on) {
      view.tabIndex = 0;
      thread.style.height = track.style.transform = '';
      line.setAttribute('d', threadPath(points));
      head.setAttribute('cx', String(threadEnds.end));
      head.setAttribute('cy', String(threadEnds.y));
      return;
    }
    view.removeAttribute('tabindex');
    view.scrollLeft = 0;
    width = document.documentElement.clientWidth;
    week = svg.clientWidth / (threadBox.width / 1000);
    edge = parseFloat(getComputedStyle(track).paddingLeft);
    const unit = svg.clientWidth / threadBox.width;
    startAt = Math.min(opening, (width * 0.72 - edge) / unit);
    // The last week ends at the page's edge, the same distance in as the first began.
    travel = Math.max(track.offsetWidth - width, 1);
    const height = `${pin.offsetHeight + travel}px`;
    if (thread.style.height !== height) thread.style.height = height;
    top = thread.getBoundingClientRect().top + scrollY;
    draw();
  }
  const later = () => {
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(draw);
  };
  addEventListener('scroll', later, { passive: true });
  addEventListener('resize', measure);
  still.addEventListener('change', measure);
  // What lies above may still change its height, and with it where the line begins.
  new ResizeObserver(() => requestAnimationFrame(measure)).observe(document.body);
  measure();
}
