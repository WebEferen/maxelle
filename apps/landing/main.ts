import { createHomeArt } from '../desktop/ui/home-art.js';

createHomeArt()(document.querySelector<HTMLElement>('.hero-art'));

const system = /Windows/.test(navigator.userAgent)
  ? 'windows'
  : /Macintosh/.test(navigator.userAgent)
    ? 'mac'
    : /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent)
      ? 'linux'
      : '';
document.querySelector(`[data-system="${system}"]`)?.setAttribute('data-yours', '');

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
for (const card of document.querySelectorAll<HTMLElement>('.card, .tile')) {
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
