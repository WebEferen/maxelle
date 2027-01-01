/** The card beside System Settings. Pulling it picks up the app itself, ready for the list there. */
const host = globalThis.__TAURI__;
const invoke = host?.core?.invoke;
const guide = document.querySelector<HTMLElement>('#guide');
const write = (id: string, words: string) => {
  const place = document.querySelector(id);
  if (place) place.textContent = words;
};

document.querySelector('.close')?.addEventListener('click', () => void invoke?.('guide_close'));
let pressed: { x: number; y: number } | undefined;
addEventListener('pointerdown', (event) => {
  const onButton = event.target instanceof Element && event.target.closest('button');
  pressed = event.button || onButton ? undefined : { x: event.screenX, y: event.screenY };
});
addEventListener('pointermove', (event) => {
  if (!pressed || Math.hypot(event.screenX - pressed.x, event.screenY - pressed.y) < 3) return;
  pressed = undefined;
  void invoke?.('guide_drag');
});
addEventListener('pointerup', () => (pressed = undefined));
void host?.event?.listen?.('guide-done', () => {
  if (guide) guide.dataset.done = '';
  write('#head', 'Maxelle has access');
  write('#hint', 'You can go back to it now.');
});

export {};
