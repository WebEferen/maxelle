import {
  voiceStart,
  voiceStop,
  voiceDiscard,
  voiceTranscribe,
  voiceOnDevice,
} from '@maxelle/desktop-platform';
import { action as button } from '@maxelle/design-system';
import { Dictation, elapsed, insertAt, type DictationState } from './dictation.js';
import type { VoiceContext } from './types.js';

let dictation: Dictation | undefined;
let ctx: VoiceContext;
let ticking: ReturnType<typeof setInterval> | undefined;

const control = (key: string) =>
  document.querySelector<HTMLButtonElement>(
    `[data-action="voice-toggle"][data-id="${CSS.escape(key)}"]`,
  );
const fieldOf = (key: string) =>
  control(key)?.closest('form')?.querySelector<HTMLTextAreaElement>('textarea');

/** Writes the recording state onto whatever copy of the button is on screen. */
function paint(state: DictationState) {
  const mic = control(state.key);
  const status = mic?.parentElement?.querySelector<HTMLElement>('.mic-status');
  if (!mic || !status) return;
  const recording = state.phase === 'recording';
  mic.dataset.phase = state.phase;
  mic.setAttribute('aria-pressed', String(recording));
  mic.title = recording ? 'Stop dictation' : 'Dictate';
  status.textContent = recording
    ? `Listening ${elapsed(Date.now() - state.startedAt)}`
    : state.phase === 'idle' && state.message === 'Text added'
      ? ''
      : state.message;
}

function changed(state: DictationState) {
  clearInterval(ticking);
  if (state.phase === 'recording') ticking = setInterval(() => paint(state), 500);
  paint(state);
  ctx.announce(state.message);
}

function insert(key: string, text: string) {
  const field = fieldOf(key);
  if (!field) return;
  const next = insertAt(field.value, text, field.selectionStart, field.selectionEnd);
  field.value = next.value.slice(0, field.maxLength > 0 ? field.maxLength : undefined);
  field.focus();
  field.setSelectionRange(next.caret, next.caret);
  // The composers keep their drafts from input events.
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

function machine(context: VoiceContext): Dictation {
  ctx = context;
  dictation ??= new Dictation(
    {
      onDevice: voiceOnDevice,
      start: voiceStart,
      stop: voiceStop,
      discard: voiceDiscard,
      transcribe: voiceTranscribe,
    },
    {
      language: () => ctx.language || navigator.language,
      hasKey: () => ctx.hasKey,
      changed,
      insert,
      confirm: (seconds) =>
        ctx.modal(
          'Transcribe this recording?',
          `<p>${seconds} seconds captured. This computer cannot transcribe this language, so the recording goes to OpenAI using your saved key. You can edit the text before sending it.</p><div class="actions">` +
            button('close', 'Discard') +
            button('voice-transcribe', 'Send audio to OpenAI', { className: 'primary' }) +
            '</div>',
        ),
      closeConfirm: () => ctx.close(),
    },
  );
  return dictation;
}

export async function voiceAction(action: string, id: string, context: VoiceContext) {
  if (!context.native) throw new Error('Microphone capture is available in the desktop app.');
  if (action === 'voice-toggle') await machine(context).toggle(id);
  if (action === 'voice-transcribe') await machine(context).send();
}
export async function voiceDialogClosed() {
  if (dictation?.confirming) await dictation.discard();
}
/** Call after every draw: a field that left the screen takes its recording with it. */
export function voiceRendered() {
  const state = dictation?.state;
  if (!state?.key) return;
  if (control(state.key)) paint(state);
  else if (state.phase !== 'idle') void dictation?.discard();
}
/** Returns true when Escape was used up by a recording. */
export function voiceEscape(): boolean {
  if (!dictation || dictation.confirming || dictation.state.phase === 'idle') return false;
  void dictation.discard();
  return true;
}
