/** The status window that stays above other apps while an agent works in them. */
const host = globalThis.__TAURI__;
const invoke = host?.core?.invoke;
const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);

function show(value: unknown) {
  const banner = find('#banner');
  const head = find('#head');
  const step = find('#step');
  if (!banner || !head || !step) return;
  banner.hidden = typeof value !== 'object' || value === null;
  if (typeof value !== 'object' || value === null) return;
  const state = new Map<string, unknown>(Object.entries(value));
  const text = (key: string) => {
    const entry = state.get(key);
    return typeof entry === 'string' ? entry : '';
  };
  const ask = text('ask');
  const turn = text('kind') === 'hand-over';
  head.textContent = ask
    ? turn
      ? 'Your turn'
      : 'May I?'
    : `Using ${{ browser: 'the browser', cloud: 'the cloud computer' }[text('target')] ?? 'this computer'}`;
  step.textContent = ask || text('step');
  banner.toggleAttribute('data-asks', ask !== '');
  const labels = { decline: turn ? 'I can’t' : 'Don’t', allow: turn ? 'Done, go on' : 'Allow' };
  for (const [answer, label] of Object.entries(labels)) {
    const button = find(`[data-answer="${answer}"]`);
    if (!button) continue;
    button.hidden = !ask;
    button.textContent = label;
  }
}

document.addEventListener('click', (event) => {
  const button = event.target instanceof Element && event.target.closest('[data-answer]');
  if (button instanceof HTMLElement)
    void invoke?.('control_banner_answer', { answer: button.dataset.answer });
});
// Anywhere but a button carries the window.
let pressed: { x: number; y: number } | undefined;
addEventListener('pointerdown', (event) => {
  const onButton = event.target instanceof Element && event.target.closest('button');
  pressed = event.button || onButton ? undefined : { x: event.screenX, y: event.screenY };
});
addEventListener('pointermove', (event) => {
  if (!pressed || Math.hypot(event.screenX - pressed.x, event.screenY - pressed.y) < 4) return;
  pressed = undefined;
  void invoke?.('plugin:window|start_dragging');
});
addEventListener('pointerup', () => (pressed = undefined));
void host?.event?.listen?.('control-state', ({ payload }) => show(payload));
void invoke?.('control_banner_state').then(show);

export {};
