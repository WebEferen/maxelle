/** The floating head of Focus mode and the bar it opens into. */
import { icon } from '@maxelle/design-system';
import {
  voiceDiscard,
  voiceOnDevice,
  voiceStart,
  voiceStop,
  voiceTranscribe,
  type FocusState,
} from '@maxelle/desktop-platform';
import { Dictation, elapsed, insertAt, type DictationState } from './dictation.js';
import { renderMarkdown } from './markdown.js';
import { shimmer } from './waiting.js';

const host = globalThis.__TAURI__;
const call = async (command: string, args?: Record<string, unknown>) =>
  host?.core?.invoke?.(command, args);
function find<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error('Missing element: ' + selector);
  return element;
}
const helper = find('#helper');
const card = find('#card');
const reply = find('#reply');
const note = find('#note');
const buttons = find('#buttons');
const bar = find<HTMLFormElement>('#bar');
const field = find<HTMLInputElement>('#text');
const heard = find('#heard');
const mic = find<HTMLButtonElement>('#mic');
const head = find<HTMLButtonElement>('#head');

mic.innerHTML = icon('mic');
find('#send').innerHTML = icon('send');
find('#main').innerHTML = icon('open');

const closingMs = 240;
const still = matchMedia('(prefers-reduced-motion: reduce)');
let state: FocusState = {
  busy: false,
  phrase: '',
  text: '',
  note: '',
  error: '',
  fix: '',
  step: '',
  ask: null,
  computer: true,
  language: '',
  hasKey: false,
};
let open = false;
let height = 0;
let closing: ReturnType<typeof setTimeout> | undefined;
let confirming = 0;
let problem = '';
/** The person closed the card, so the same reply does not come back. */
let dismissed = '';

async function layout(): Promise<void> {
  const place = await call('focus_layout', { open, height });
  if (typeof place !== 'object' || place === null) return;
  helper.toggleAttribute('data-right', 'right' in place && place.right === true);
  helper.toggleAttribute('data-up', 'up' in place && place.up === true);
}
const settled = (after: () => void) => setTimeout(after, still.matches ? 0 : closingMs);

async function setOpen(next: boolean, focus = true): Promise<void> {
  if (next === open) return;
  open = next;
  clearTimeout(closing);
  head.setAttribute('aria-expanded', String(open));
  head.setAttribute('aria-label', open ? 'Close the bar' : 'Maxelle');
  bar.inert = !open;
  if (open) {
    await layout();
    requestAnimationFrame(() => helper.setAttribute('data-open', ''));
    draw();
    if (focus) field.focus();
  } else {
    void dictation.discard();
    helper.removeAttribute('data-open');
    closing = settled(() => {
      height = 0;
      void layout();
    });
    void call('focus_rest');
  }
}

const button = (id: string, label: string, primary = false) =>
  `<button type="button" class="jx-button${primary ? ' jx-button--primary' : ''}" data-do="${id}">${label}</button>`;

function buttonsFor(): string {
  if (confirming) return button('discard', 'Discard') + button('transcribe', 'Send audio', true);
  if (state.ask) {
    const turn = state.ask.kind === 'hand-over';
    return (
      button('stop', 'Stop') +
      button('decline', turn ? 'I can’t' : 'Don’t') +
      button('allow', turn ? 'Done, go on' : 'Allow', true)
    );
  }
  if (state.step) return button('stop', 'Stop');
  if (state.busy) return '';
  return (
    (state.fix === 'permissions' ? button('permissions', 'Open permissions') : '') +
    (state.fix === 'model' ? button('model', 'Choose model') : '') +
    (state.text || state.note ? button('conversation', 'Open conversation') : '') +
    button('dismiss', 'Close')
  );
}
let drawn = '';
function draw(): void {
  const words = confirming
    ? `${confirming} seconds recorded. This computer cannot transcribe this language, so the recording would go to OpenAI with your saved key.`
    : problem || state.ask?.text || state.error;
  const working = !words && state.busy && !state.text;
  const line = state.step || state.phrase || 'Thinking';
  const key = JSON.stringify([confirming, problem, state]);
  if (key === drawn) return;
  drawn = key;
  helper.toggleAttribute('data-busy', state.busy && !state.ask);
  helper.toggleAttribute('data-asks', state.ask !== null);
  const shown = !!(words || state.busy || state.text) && resultKey() !== dismissed;
  // A question needs an answer even when the bar is closed.
  if (state.ask && !open) return void setOpen(true, false);
  card.hidden = !shown;
  if (shown) {
    if (working) {
      if (reply.dataset.line !== line) {
        reply.dataset.line = line;
        reply.innerHTML = `<span class="sr-only">Maxelle is working</span><span class="turn-line" aria-hidden="true">${shimmer(line)}</span>`;
      }
    } else {
      delete reply.dataset.line;
      const near = reply.scrollHeight - reply.scrollTop - reply.clientHeight < 40;
      // Only the finished reply is read out.
      reply.setAttribute('aria-busy', String(state.busy));
      if (words) reply.textContent = words;
      else reply.innerHTML = renderMarkdown(state.text, 'helper');
      if (near && state.busy) reply.scrollTop = reply.scrollHeight;
    }
    note.textContent = state.note;
    note.hidden = !state.note || !!words || state.busy;
    const next = buttonsFor();
    if (buttons.innerHTML !== next) buttons.innerHTML = next;
    buttons.hidden = !next;
  }
  if (!open) return;
  const wanted = shown ? Math.ceil(card.offsetHeight) + 6 : 0;
  if (wanted === height) return;
  height = wanted;
  void layout();
}
/** Names a finished result. Nothing in progress can be dismissed. */
const resultKey = () =>
  state.busy || state.ask || confirming ? '' : JSON.stringify([state.text, state.error, problem]);

function heardChanged(now: DictationState): void {
  clearInterval(ticking);
  const show = () => {
    heard.textContent =
      now.phase === 'recording'
        ? elapsed(Date.now() - now.startedAt)
        : now.phase === 'transcribing' || now.phase === 'stopping'
          ? 'Writing it down…'
          : '';
  };
  show();
  if (now.phase === 'recording') ticking = setInterval(show, 500);
  mic.dataset.phase = now.phase;
  mic.setAttribute('aria-pressed', String(now.phase === 'recording'));
  mic.title = now.phase === 'recording' ? 'Stop dictation' : 'Dictate';
  if (now.phase !== 'confirming') confirming = 0;
  problem = now.phase === 'idle' && now.message !== 'Text added' ? now.message : '';
  draw();
}
let ticking: ReturnType<typeof setInterval> | undefined;
const dictation = new Dictation(
  {
    onDevice: voiceOnDevice,
    start: voiceStart,
    stop: voiceStop,
    discard: voiceDiscard,
    transcribe: voiceTranscribe,
  },
  {
    language: () => state.language || navigator.language,
    hasKey: () => state.hasKey,
    changed: heardChanged,
    insert(_key, text) {
      const next = insertAt(
        field.value,
        text,
        field.selectionStart ?? field.value.length,
        field.selectionEnd ?? field.value.length,
      );
      field.value = next.value.slice(0, field.maxLength);
      field.focus();
      field.setSelectionRange(next.caret, next.caret);
    },
    confirm(seconds) {
      confirming = seconds;
      draw();
    },
    closeConfirm() {
      confirming = 0;
      draw();
    },
  },
);

bar.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = field.value.trim();
  if (!text || state.busy) return;
  field.value = '';
  problem = '';
  dismissed = '';
  // The app the person was in comes back to the front, so a task sees what they saw.
  void call('focus_say', { text }).then(
    () => call('focus_rest'),
    (error: unknown) => {
      problem = String(error);
      field.value = text;
      draw();
    },
  );
});
mic.addEventListener('click', () => void dictation.toggle('helper'));
find('#main').addEventListener('click', () => void call('focus_act', { action: 'open' }));
buttons.addEventListener('click', (event) => {
  const chosen = event.target instanceof Element ? event.target.closest('[data-do]') : null;
  if (!(chosen instanceof HTMLElement)) return;
  const action = chosen.dataset.do ?? '';
  if (action === 'transcribe') return void dictation.send();
  if (action === 'discard') return void dictation.discard();
  if (action === 'dismiss') {
    dismissed = resultKey();
    drawn = '';
    draw();
    return field.focus();
  }
  if (['stop', 'allow', 'decline'].includes(action))
    return void call('control_banner_answer', { answer: action });
  void call('focus_act', { action });
});

// One press either opens the bar or carries the head to another place.
let pressed: { x: number; y: number } | undefined;
let carried = false;
head.addEventListener('pointerdown', (event) => {
  pressed = event.button === 0 ? { x: event.screenX, y: event.screenY } : undefined;
  carried = false;
});
addEventListener('pointermove', (event) => {
  if (!pressed || Math.hypot(event.screenX - pressed.x, event.screenY - pressed.y) < 4) return;
  pressed = undefined;
  carried = true;
  void call('plugin:window|start_dragging');
});
addEventListener('pointerup', () => (pressed = undefined));
head.addEventListener('click', (event) => {
  // A click made by the keyboard has no press before it.
  if (carried && event.detail) return void (carried = false);
  void setOpen(!open);
});
addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (dictation.state.phase !== 'idle') void dictation.discard();
  else void setOpen(false);
});

// Only the main window of this app can send it, and it always sends all of it.
const isState = (value: unknown): value is FocusState =>
  typeof value === 'object' &&
  value !== null &&
  'text' in value &&
  typeof value.text === 'string' &&
  'busy' in value &&
  'ask' in value;
const receive = (value: unknown) => {
  if (!isState(value)) return;
  state = value;
  field.placeholder = state.busy ? 'Working on it…' : 'Ask Maxelle…';
  draw();
};
void host?.event?.listen?.('focus-state', ({ payload }) => receive(payload));
void call('focus_current').then(receive);
