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
