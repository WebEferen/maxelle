import { voiceStart, voiceStop, voiceDiscard, voiceTranscribe } from '@maxelle/desktop-platform';
import { action as button } from '@maxelle/design-system';
import type { VoiceContext } from './types.js';

type VoicePhase =
  | 'ready'
  | 'starting'
  | 'recording'
  | 'stopping'
  | 'captured'
  | 'transcribing'
  | 'done';
interface VoiceSession {
  ctx: VoiceContext;
  phase: VoicePhase;
  timer: ReturnType<typeof setTimeout> | null;
}
let session: VoiceSession | null = null;
function dismissTimer(s: VoiceSession | null) {
  if (s?.timer) clearTimeout(s.timer);
}
export async function voiceDialogClosed() {
  const previous = session;
  session = null;
  dismissTimer(previous);
  if (previous && previous.phase !== 'ready' && previous.phase !== 'done') await voiceDiscard();
}
async function stopRecording(s: VoiceSession) {
  if (session !== s || s.phase !== 'recording') return;
  s.phase = 'stopping';
  dismissTimer(s);
  try {
    const { durationMs } = await voiceStop();
    if (session !== s) return;
    s.phase = 'captured';
    s.ctx.modal(
      'Transcribe this recording?',
      '<p>' +
        Math.max(1, Math.round(durationMs / 1000)) +
        ' seconds captured. Transcription sends this recording to OpenAI using your saved key. Review the text before sending it to the conversation.</p><div class="actions">' +
        button('close', 'Discard') +
        button('voice-transcribe', 'Send audio to OpenAI', { className: 'primary' }) +
        '</div>',
    );
  } catch (err) {
    if (session !== s) return;
    await voiceDialogClosed();
    s.ctx.close();
    s.ctx.fail(err);
  }
}
export async function voiceAction(action: string, ctx: VoiceContext) {
  if (!ctx.native) throw new Error('Microphone capture is available in the desktop app.');
  if (action === 'voice-open') {
    if (session) return;
    if (!ctx.hasKey) {
      ctx.modal(
        'Voice dictation',
        '<p>Add an OpenAI API key in Settings to use optional audio transcription. Typed conversations use your selected conversation provider.</p>' +
          button('go', 'Open settings', { id: 'settings', className: 'primary' }),
      );
      return;
    }
    session = { ctx, phase: 'ready', timer: null };
    ctx.modal(
      'Dictate a message',
      '<p>Record up to 45 seconds. Audio stays in memory on this device until you choose to transcribe it with OpenAI.</p><div class="actions">' +
        button('close', 'Cancel') +
        button('voice-start', 'Start recording', { className: 'primary' }) +
        '</div>',
    );
    return;
  }
  const active = session;
  if (!active) return;
  if (action === 'voice-start' && active.phase === 'ready') {
    active.phase = 'starting';
    try {
      const { maxSeconds } = await voiceStart();
      if (session !== active) {
        await voiceDiscard();
        return;
      }
      active.phase = 'recording';
      ctx.modal(
        'Recording…',
        '<div class="turn-wait"><img class="speaking-art" src="./assets/maxelle.svg" alt=""><span>Microphone active · up to ' +
          Number(maxSeconds) +
          ' seconds</span></div><div class="actions">' +
          button('close', 'Discard') +
          button('voice-stop', 'Stop recording', { className: 'primary' }) +
          '</div>',
      );
      active.timer = setTimeout(() => stopRecording(active), maxSeconds * 1000);
    } catch (err) {
      if (session === active) {
        session = null;
        ctx.close();
        throw err;
      }
    }
    return;
  }
  if (action === 'voice-stop') return stopRecording(active);
  if (action === 'voice-transcribe' && active.phase === 'captured') {
    active.phase = 'transcribing';
    ctx.modal(
      'Transcribing…',
      '<p>Waiting for OpenAI. Your transcript will appear as an editable draft.</p>',
    );
    try {
      const text = await voiceTranscribe();
      if (session !== active) return;
      if (typeof text !== 'string' || !text.trim()) throw new Error('No speech was transcribed.');
      active.phase = 'done';
      ctx.draft(text);
      ctx.close();
    } catch (err) {
      if (session !== active) return;
      await voiceDialogClosed();
      ctx.close();
      throw err;
    }
  }
}
