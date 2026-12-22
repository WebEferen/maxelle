import type { VoiceEngine } from '../bridge/platform.js';

export interface DictationBridge {
  onDevice(language: string): Promise<boolean>;
  start(): Promise<{ maxSeconds: number }>;
  stop(): Promise<{ durationMs: number }>;
  discard(): Promise<void>;
  transcribe(engine: VoiceEngine, language: string): Promise<string>;
}
export type DictationPhase =
  | 'idle'
  | 'starting'
  | 'recording'
  | 'stopping'
  | 'confirming'
  | 'transcribing';
export interface DictationState {
  /** The field being dictated into. */
  key: string;
  phase: DictationPhase;
  startedAt: number;
  message: string;
}
export interface DictationHost {
  language(): string;
  hasKey(): boolean;
  changed(state: DictationState): void;
  insert(key: string, text: string): void;
  /** Asks before audio leaves the computer. */
  confirm(seconds: number): void;
  closeConfirm(): void;
}

interface Session {
  key: string;
  phase: DictationPhase;
  onDevice: boolean;
  startedAt: number;
  timer?: ReturnType<typeof setTimeout>;
}
export const needsKey = 'Dictation in this language needs an OpenAI key.';

/** One recording at a time. A result that arrives for an abandoned session is dropped. */
export class Dictation {
  private session: Session | undefined;
  private last: DictationState = { key: '', phase: 'idle', startedAt: 0, message: '' };
  private readonly bridge: DictationBridge;
  private readonly host: DictationHost;

  constructor(bridge: DictationBridge, host: DictationHost) {
    this.bridge = bridge;
    this.host = host;
  }
  get state(): DictationState {
    return this.last;
  }
  private report(key: string, phase: DictationPhase, message = '', startedAt = 0) {
    this.last = { key, phase, message, startedAt };
    this.host.changed(this.last);
  }
  private move(session: Session, phase: DictationPhase, message: string) {
    session.phase = phase;
    this.report(session.key, phase, message, session.startedAt);
  }
  private end(session: Session, message: string) {
    clearTimeout(session.timer);
    this.session = undefined;
    this.report(session.key, 'idle', message);
  }

  async toggle(key: string): Promise<void> {
    const current = this.session;
    if (current?.key === key) {
      if (current.phase === 'recording') await this.stop(current);
      return;
    }
    if (current) await this.discard();
    const session: Session = { key, phase: 'starting', onDevice: false, startedAt: 0 };
    this.session = session;
    this.move(session, 'starting', 'Starting the microphone');
    try {
      session.onDevice = await this.bridge.onDevice(this.host.language());
      if (this.session !== session) return;
      if (!session.onDevice && !this.host.hasKey()) return this.end(session, needsKey);
      const { maxSeconds } = await this.bridge.start();
      if (this.session !== session) return await this.bridge.discard();
      session.startedAt = Date.now();
      session.timer = setTimeout(() => void this.stop(session), maxSeconds * 1000);
      this.move(session, 'recording', 'Listening');
    } catch (error) {
      await this.fail(session, error);
    }
  }

  private async stop(session: Session): Promise<void> {
    if (this.session !== session || session.phase !== 'recording') return;
    clearTimeout(session.timer);
    this.move(session, 'stopping', 'Stopping');
    try {
      const { durationMs } = await this.bridge.stop();
      if (this.session !== session) return;
      if (session.onDevice) return await this.transcribe(session, 'device');
      this.move(session, 'confirming', 'Waiting for your confirmation');
      this.host.confirm(Math.max(1, Math.round(durationMs / 1000)));
    } catch (error) {
      await this.fail(session, error);
    }
  }

  /** The person agreed to send the recording to OpenAI. */
  async send(): Promise<void> {
    const session = this.session;
    if (session?.phase !== 'confirming') return;
    try {
      await this.transcribe(session, 'openai');
    } catch (error) {
      await this.fail(session, error);
    }
  }

  private async transcribe(session: Session, engine: VoiceEngine): Promise<void> {
    this.move(session, 'transcribing', 'Turning speech into text');
    const text = await this.bridge.transcribe(engine, this.host.language());
    if (this.session !== session) return;
    if (!text.trim()) throw new Error('No speech was transcribed.');
    this.end(session, 'Text added');
    if (engine === 'openai') this.host.closeConfirm();
    this.host.insert(session.key, text.trim());
  }

  private async fail(session: Session, error: unknown): Promise<void> {
    if (this.session !== session) return;
    const asked = session.phase === 'confirming' || session.phase === 'transcribing';
    this.end(session, String(error instanceof Error ? error.message : error).slice(0, 200));
    if (asked && !session.onDevice) this.host.closeConfirm();
    await this.bridge.discard().catch(() => {});
  }

  /** Leaving the field, Escape or closing the confirmation throws the audio away. */
  async discard(): Promise<void> {
    const session = this.session;
    if (!session) return;
    this.end(session, '');
    await this.bridge.discard();
  }
  get confirming(): boolean {
    const phase = this.session?.phase;
    return !this.session?.onDevice && (phase === 'confirming' || phase === 'transcribing');
  }
}

export function insertAt(value: string, text: string, start: number, end: number) {
  const before = value.slice(0, start);
  const after = value.slice(end);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const tail = after && !/^\s/.test(after) ? ' ' : '';
  return {
    value: before + lead + text + tail + after,
    caret: before.length + lead.length + text.length,
  };
}
export const elapsed = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};
