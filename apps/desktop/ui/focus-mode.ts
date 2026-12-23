import type { Message, Workspace } from '@maxelle/core';
import type { FocusFile, FocusState } from '@maxelle/desktop-platform';
import type { LiveControl } from './control.js';
import { replyProblem } from './reply-error.js';
import { waitingPhrase } from './waiting.js';

const pushMs = 150;
/** After a longer pause the next message starts a new conversation. */
const freshMs = 30 * 60_000;

const waits = ({ plan, automation, connect, recall, control, memory, post }: Message) =>
  plan?.state === 'proposed' ||
  automation?.state === 'proposed' ||
  connect?.state === 'offered' ||
  memory?.state === 'proposed' ||
  recall?.state === 'asked' ||
  control?.state === 'asked' ||
  post?.state === 'asked';

/** What a finished reply changed, in one line. */
export function replyNote(message: Message): string {
  if (waits(message)) return 'Something waits for your answer in the conversation.';
  const added = [
    ...(message.plan?.state === 'added' ? message.plan.items.map((item) => item.title) : []),
    ...(message.automation?.state === 'added' ? [message.automation.offer.title] : []),
  ];
  return added.length ? 'Added: ' + added.join(', ') : '';
}

export interface FocusHost {
  current(): Workspace;
  busy(roomId: string): boolean;
  error(roomId: string): string;
  live(roomId: string): LiveControl | undefined;
  draft(roomId: string): string;
  computer(): boolean;
  hasKey(): boolean;
  recording?(): boolean;
  /** Starts or continues the conversation and returns when the reply is there. */
  say(roomId: string, text: string, files: readonly FocusFile[]): Promise<string>;
  push(state: FocusState): Promise<void>;
}

/** Runs the conversation of the floating helper and keeps it up to date. */
export class FocusMode {
  #room = '';
  #timer: ReturnType<typeof setInterval> | undefined;
  #sent = '';
  #started = 0;
  #failed = '';
  #on = false;
  #news: FocusState['news'] = [];
  readonly #host: FocusHost;
  constructor(host: FocusHost) {
    this.#host = host;
  }

  get roomId(): string {
    return this.#room;
  }

  get on(): boolean {
    return this.#on;
  }

  /** Something happened out of sight. It stays until the person has looked. */
  tell(news: { id: string; title: string; body: string }): void {
    const own = !!this.#room && news.id.startsWith(`room:${this.#room}:`);
    const others = this.#news.filter((item) => item.id !== news.id);
    this.#news = [...others, { ...news, own }].slice(-20);
  }
  seen(): void {
    this.#news = [];
  }

  set(on: boolean): void {
    clearInterval(this.#timer);
    this.#on = on;
    this.#news = [];
    this.#sent = '';
    if (!on) return;
    this.#room = '';
    this.#failed = '';
    this.#push();
    this.#timer = setInterval(() => this.#push(), pushMs);
  }

  async say(text: string, files: readonly FocusFile[] = [], now = Date.now()): Promise<void> {
    const room = this.#host.current().rooms.find((entry) => entry.id === this.#room);
    const last = room?.messages.at(-1);
    if (!last || now - Date.parse(last.createdAt) > freshMs) this.#room = '';
    if (this.#room && this.#host.busy(this.#room)) return;
    this.#started = now;
    this.#failed = '';
    try {
      this.#room = await this.#host.say(this.#room, text, files);
    } catch (error) {
      this.#failed = error instanceof Error ? error.message : String(error);
    }
  }
  /** The conversation exists before its reply does. */
  follow(roomId: string): void {
    this.#room = roomId;
  }

  state(now = Date.now()): FocusState {
    const host = this.#host;
    const { settings, rooms } = host.current();
    const room = rooms.find((entry) => entry.id === this.#room);
    const busy = !!room && host.busy(room.id);
    const live = room && host.live(room.id);
    const last = room?.messages.at(-1);
    const answer = last?.role === 'assistant' ? last : undefined;
    const raw = this.#failed || (room && !busy ? host.error(room.id) : '');
    const problem = raw ? replyProblem(raw) : undefined;
    return {
      busy,
      phrase: busy ? waitingPhrase(this.#started, now) : '',
      text: busy ? host.draft(this.#room) : (answer?.text ?? ''),
      note: !busy && answer ? replyNote(answer) : '',
      error: problem?.text ?? '',
      fix: problem?.access ? 'permissions' : problem?.chooseModel ? 'model' : '',
      step: live ? (live.status.steps.at(-1) ?? 'Getting ready') : '',
      ask: live?.status.ask ? { kind: live.status.ask.kind, text: live.status.ask.text } : null,
      computer: host.computer(),
      language: settings.dictation ?? '',
      hasKey: host.hasKey(),
      ...(host.recording?.() ? { recording: true } : {}),
      news: this.#news,
    };
  }

  #push(): void {
    const state = this.state();
    const next = JSON.stringify(state);
    if (next === this.#sent) return;
    this.#sent = next;
    this.#host.push(state).catch(() => (this.#sent = ''));
  }
}
