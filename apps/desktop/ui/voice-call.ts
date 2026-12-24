import { mentionedAgents, type Workspace } from '@maxelle/core';
import type { VoiceEngine } from '../bridge/platform.js';

export interface CallBridge {
  onDevice(language: string): Promise<boolean>;
  start(): Promise<{ maxSeconds: number }>;
  stop(): Promise<unknown>;
  discard(): Promise<void>;
  transcribe(engine: VoiceEngine, language: string): Promise<string>;
  level(): Promise<{ level: number; seconds: number }>;
}
export interface CallSpeaker {
  /** False when the computer has no local voice for the language. */
  prepare(language: string): Promise<boolean>;
  /** Gets the sentence that comes next ready, so there is no gap before it. */
  ahead(text: string, agentId: string): void;
  /** Settles when the sentence was said or cut off. */
  speak(text: string, agentId: string): Promise<void>;
  stop(): void;
  /** Lets go of the sound output when the call is over. */
  close(): void;
}
export interface CallClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}
export interface CallHost {
  language(): string;
  hasKey(): boolean;
  /** Every agent, and the ones in this conversation. */
  agents(): { all: Workspace; present: readonly string[] };
  /** Posts the person's words to the conversation. */
  say(text: string, invite: readonly string[]): Promise<void>;
  /** Resolves with the whole reply once it is in the conversation. */
  reply(agentId: string): Promise<string>;
  /** The reply as far as it is written. */
  draft(): string;
  changed(state: CallState): void;
  level(value: number): void;
}
export type CallPhase =
  | 'starting'
  | 'consent'
  | 'blocked'
  | 'listening'
  | 'muted'
  | 'thinking'
  | 'speaking'
  | 'error'
  | 'ended';
export interface CallState {
  phase: CallPhase;
  muted: boolean;
  /** The agent whose turn it is, empty on the person's turn. */
  agentId: string;
  you: string;
  reply: { agentId: string; text: string };
  voiced: boolean;
  message: string;
  /** Said once, calmly: minutes are low, or the voice changed. */
  note?: string;
  /** Something waits for approval in the conversation. */
  card?: boolean;
}

export const consentText =
  'This computer cannot transcribe this language, so what you say in this call goes to OpenAI with your saved key.';
export const blockedText =
  'This computer cannot transcribe this language. Add an OpenAI key or choose another dictation language in Settings.';
export const silentText =
  'The microphone hears nothing. Check it, and allow Maxelle to use it in your system settings.';

const tickMs = 100;
const pauseMs = 1100;
const idleMs = 20_000;

/** Finds the end of speech by the pause after it, over a noise floor that follows the room. */
export class Silence {
  started = false;
  private floor: number | undefined;
  private loud = 0;
  private quietSince: number | undefined;
  private peak = 0;

  /** True while the input was nothing but zeros. */
  get silent(): boolean {
    return this.peak === 0;
  }

  push(level: number, at: number): 'wait' | 'speech' | 'end' | 'idle' {
    this.peak = Math.max(this.peak, level);
    this.floor ??= Math.min(level, 0.02);
    const threshold = Math.max(this.floor * 3, 0.012);
    // Very slow during speech, so that a noise that stays does not hold the turn open.
    const rate = level < this.floor ? 0.4 : this.started ? 0.005 : 0.05;
    this.floor += (level - this.floor) * rate;
    if (!this.started) {
      this.loud = level > threshold ? this.loud + 1 : 0;
      this.started = this.loud >= 2;
      if (this.started) return 'speech';
      return at >= idleMs ? 'idle' : 'wait';
    }
    if (level > threshold * 0.7) {
      this.quietSince = undefined;
      return 'speech';
    }
    this.quietSince ??= at;
    return at - this.quietSince >= pauseMs ? 'end' : 'speech';
  }
}

/** The words of a reply without markdown, code and addresses. */
export function speakable(markdown: string): string {
  const lines = markdown
    // A fence that is still open while the reply is written is code too.
    .replace(/(```|~~~)[\s\S]*?(\1|$)/g, '\n')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\b(?:https?:\/\/|www\.)[^\s<>()]*[^\s<>().,;:!?]/g, '')
    .replace(/<[^>\n]*>/g, '')
    .replace(/`/g, '')
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '')
        .replace(/^[\s|:-]+$/, '')
        .replace(/\|/g, ' ')
        .replace(/\*+|~~/g, '')
        .replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '')
        .replace(/\(\s*\)/g, '')
        .replace(/\s+/g, ' ')
        .replace(/ ([.,;:!?])/g, '$1')
        .trim(),
    )
    .filter(Boolean);
  return lines
    .map((line, index) =>
      index < lines.length - 1 && !/[.!?:;,…]$/.test(line) ? line + '.' : line,
    )
    .join(' ');
}

const longest = 200;
/** Short pieces: WebKit stops in the middle of a long utterance. */
export function sentences(text: string): string[] {
  return text.split(/(?<=[.!?…])\s+/u).flatMap((sentence) => {
    const parts: string[] = [];
    let rest = sentence.trim();
    while (rest.length > longest) {
      const head = rest.slice(0, longest);
      const comma = Math.max(head.lastIndexOf(', '), head.lastIndexOf('; '));
      const space = head.lastIndexOf(' ');
      const cut = comma > longest / 2 ? comma + 1 : space > 0 ? space : longest;
      parts.push(rest.slice(0, cut));
      rest = rest.slice(cut).trim();
    }
    return rest ? [...parts, rest] : parts;
  });
}

const word = (pattern: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}_])(?:${pattern})(?![\\p{L}\\p{N}_])`, 'iu');
const everyone = word('everyone|everybody|wszyscy');

/** Who answers: agents named with @ or aloud, all of them, or whoever spoke last. */
export function answerers(
  text: string,
  workspace: Workspace,
  present: readonly string[],
  last: string,
): { ids: string[]; invite: string[] } {
  const mentioned = mentionedAgents(workspace, text);
  if (mentioned.length)
    return { ids: mentioned, invite: mentioned.filter((id) => !present.includes(id)) };
  const named = present
    .flatMap((id) => {
      const name = workspace.agents.find((agent) => agent.id === id)?.name ?? '';
      const at = name ? text.search(word(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))) : -1;
      return at < 0 ? [] : [{ id, at }];
    })
    .sort((a, b) => a.at - b.at)
    .map((entry) => entry.id);
  if (named.length) return { ids: named, invite: [] };
  if (everyone.test(text)) return { ids: [...present], invite: [] };
  return { ids: [present.includes(last) ? last : (present[0] ?? '')], invite: [] };
}

export interface Voice {
  voiceURI: string;
  name: string;
  lang: string;
  localService: boolean;
  default: boolean;
}
export interface ChosenVoice<V extends Voice> {
  voice: V;
  pitch: number;
}

/** Apple's joke and robot voices. Alex is the one good voice with the old prefix. */
const novelty = /eloquence|speech\.synthesis\.voice\.(?!Alex$)/i;
const quality = (voice: Voice) => {
  const id = voice.voiceURI + ' ' + voice.name;
  if (/premium|natural|neural/i.test(id)) return 3;
  if (/enhanced/i.test(id)) return 2;
  return /compact/i.test(id) ? 0 : 1;
};

/** A voice on this computer for every agent, the same one each time for the same list. */
export function chooseVoices<V extends Voice>(
  voices: readonly V[],
  language: string,
  agentIds: readonly string[],
): Map<string, ChosenVoice<V>> {
  const tag = (value: string) => value.replace('_', '-').toLowerCase();
  const base = tag(language).split('-')[0];
  const local = voices.filter(
    (voice) => voice.localService && tag(voice.lang).split('-')[0] === base,
  );
  const normal = local.filter((voice) => !novelty.test(voice.voiceURI));
  const exact = (voice: Voice) => Number(tag(voice.lang) === tag(language));
  const ranked = (normal.length ? normal : local).sort(
    (a, b) =>
      quality(b) - quality(a) ||
      exact(b) - exact(a) ||
      Number(b.default) - Number(a.default) ||
      a.voiceURI.localeCompare(b.voiceURI),
  );
  // With fewer voices than agents, pitch keeps them apart.
  const pitches = [1, 0.85, 1.15, 0.7, 1.3];
  return new Map(
    ranked.length
      ? agentIds.map((id, index) => [
          id,
          {
            voice: ranked[index % ranked.length]!,
            pitch: pitches[Math.floor(index / ranked.length) % pitches.length]!,
          },
        ])
      : [],
  );
}

const bundledVoices = 10;
/** One of the bundled voices for every agent. Maxelle keeps hers. */
export function bundledVoice(agentId: string, agentIds: readonly string[]): number {
  const hers = 1;
  if (agentId === 'maxelle') return hers;
  const others = agentIds.filter((id) => id !== 'maxelle');
  const place = Math.max(0, others.indexOf(agentId)) % (bundledVoices - 1);
  return place < hers ? place : place + 1;
}

const messageOf = (error: unknown) =>
  String(error instanceof Error ? error.message : error).slice(0, 200);

/** A call as the window sees it, with the voice of this computer or of the cloud. */
export interface CallSession {
  readonly state: CallState;
  start(): Promise<void>;
  mute(): void;
  stopTalking(): void;
  consent(): Promise<void>;
  retry(): void;
  end(): void;
}

/** One call: listen, transcribe, post, speak the replies, listen again. */
export class VoiceCall implements CallSession {
  state: CallState = {
    phase: 'starting',
    muted: false,
    agentId: '',
    you: '',
    reply: { agentId: '', text: '' },
    voiced: true,
    message: '',
  };
  /** Anything that belongs to an earlier turn is dropped when it arrives. */
  private turn = 0;
  private mic: Promise<unknown> = Promise.resolve();
  private writing: Promise<unknown> = Promise.resolve();
  private engine: VoiceEngine = 'device';
  private again: () => void = () => {};
  private last: string;

  private readonly bridge: CallBridge;
  private readonly clock: CallClock;
  private readonly speaker: CallSpeaker;
  private readonly host: CallHost;

  constructor(
    bridge: CallBridge,
    clock: CallClock,
    speaker: CallSpeaker,
    host: CallHost,
    last = '',
  ) {
    this.bridge = bridge;
    this.clock = clock;
    this.speaker = speaker;
    this.host = host;
    this.last = last;
  }

  private set(patch: Partial<CallState>): void {
    this.state = { ...this.state, ...patch };
    this.host.changed(this.state);
  }
  /** Microphone commands go one at a time, or a late discard would end a newer recording. */
  private queue<T>(command: () => Promise<T>): Promise<T> {
    const result = this.mic.then(command);
    this.mic = result.catch(() => {});
    return result;
  }
  private drop(): void {
    this.host.level(0);
    this.queue(() => this.bridge.discard()).catch(() => {});
  }
  private fail(error: unknown, again: () => void): void {
    this.again = again;
    this.drop();
    this.set({ phase: 'error', agentId: '', message: messageOf(error) });
  }

  async start(): Promise<void> {
    const turn = ++this.turn;
    this.set({ phase: 'starting', message: '' });
    try {
      const voiced = await this.speaker.prepare(this.host.language());
      const local = await this.bridge.onDevice(this.host.language());
      if (turn !== this.turn) return;
      this.set({ voiced });
      if (!local)
        return this.set(
          this.host.hasKey()
            ? { phase: 'consent', message: consentText }
            : { phase: 'blocked', message: blockedText },
        );
      this.engine = 'device';
      await this.listen();
    } catch (error) {
      if (turn === this.turn) this.fail(error, () => void this.start());
    }
  }

  /** The person agreed to send what they say in this call to OpenAI. */
  async consent(): Promise<void> {
    if (this.state.phase !== 'consent') return;
    this.engine = 'openai';
    await this.listen();
  }

  private async listen(): Promise<void> {
    const turn = ++this.turn;
    if (this.state.muted) return this.set({ phase: 'muted', agentId: '', message: '' });
    this.set({ phase: 'listening', agentId: '', message: '' });
    try {
      const { maxSeconds } = await this.queue(async () => {
        await this.bridge.discard();
        return this.bridge.start();
      });
      const silence = new Silence();
      const started = this.clock.now();
      while (turn === this.turn) {
        await this.clock.sleep(tickMs);
        if (turn !== this.turn) return;
        const { level } = await this.bridge.level();
        if (turn !== this.turn) return;
        this.host.level(level);
        const at = this.clock.now() - started;
        const heard = silence.push(level, at);
        const full = at >= (maxSeconds - 1) * 1000;
        if (heard === 'end' || (full && silence.started)) return await this.understand(turn);
        if (heard === 'idle' || full) {
          if (silence.silent) throw new Error(silentText);
          void this.listen();
          return;
        }
      }
    } catch (error) {
      if (turn === this.turn) this.fail(error, () => void this.listen());
    }
  }

  private async understand(turn: number): Promise<void> {
    this.host.level(0);
    this.set({ phase: 'thinking' });
    let agentIds: string[];
    try {
      await this.queue(() => this.bridge.stop());
      if (turn !== this.turn) return;
      const text = (await this.bridge.transcribe(this.engine, this.host.language())).trim();
      if (turn !== this.turn) return;
      if (!text) return void this.listen();
      // An interrupted reply is still being written, and the conversation takes one at a time.
      await this.writing;
      if (turn !== this.turn) return;
      const { all, present } = this.host.agents();
      const { ids, invite } = answerers(text, all, present, this.last);
      this.set({ you: text, reply: { agentId: '', text: '' } });
      await this.host.say(text, invite);
      agentIds = ids;
    } catch (error) {
      if (turn !== this.turn) return;
      if (/no speech/i.test(messageOf(error))) return void this.listen();
      return this.fail(error, () => void this.listen());
    }
    if (turn === this.turn) await this.answer(turn, agentIds);
  }

  private async answer(turn: number, agentIds: readonly string[]): Promise<void> {
    for (const [index, agentId] of agentIds.entries()) {
      this.last = agentId;
      this.set({ phase: 'thinking', agentId, message: '' });
      try {
        await this.hear(turn, agentId);
      } catch (error) {
        if (turn !== this.turn) return;
        return this.fail(error, () => void this.answer(++this.turn, agentIds.slice(index)));
      }
      if (turn !== this.turn) return;
    }
    await this.listen();
  }

  private prepare(sentence: string, agentId: string): void {
    if (this.state.voiced) this.speaker.ahead(sentence, agentId);
  }

  /** Says one reply, sentence by sentence while it is still being written. */
  private async hear(turn: number, agentId: string): Promise<void> {
    const said = new Set<string>();
    const waiting: string[] = [];
    let speech = Promise.resolve();
    let written = false;
    const say = (all: string[]) => {
      for (const sentence of all) {
        if (said.has(sentence)) continue;
        said.add(sentence);
        waiting.push(sentence);
        // Only the next one: the rest would hold the voice back after a cut.
        if (waiting.length === 1) this.prepare(sentence, agentId);
        speech = speech.then(async () => {
          if (turn !== this.turn) return;
          waiting.shift();
          const before = this.state.reply.agentId === agentId ? this.state.reply.text + ' ' : '';
          this.set({ phase: 'speaking', reply: { agentId, text: before + sentence } });
          if (!this.state.voiced) return;
          const spoken = this.speaker.speak(sentence, agentId).catch(() => {});
          if (waiting[0]) this.prepare(waiting[0], agentId);
          await spoken;
        });
      }
    };
    const pending = this.host.reply(agentId);
    this.writing = pending.catch(() => {});
    void (async () => {
      while (!written && turn === this.turn) {
        await this.clock.sleep(tickMs * 2);
        // The last sentence may still be growing.
        if (!written) say(sentences(speakable(this.host.draft())).slice(0, -1));
      }
    })();
    let text: string;
    try {
      text = await pending;
    } finally {
      written = true;
    }
    if (turn !== this.turn) return;
    say(sentences(speakable(text)));
    await speech;
    // Without a voice the reply needs time to be read.
    if (!this.state.voiced && turn === this.turn)
      await this.clock.sleep(Math.min(1500 + this.state.reply.text.length * 45, 12_000));
  }

  mute(): void {
    const muted = !this.state.muted;
    if (muted && this.state.phase === 'listening') {
      this.turn++;
      this.drop();
      this.set({ muted, phase: 'muted' });
    } else {
      this.set({ muted });
      if (!muted && this.state.phase === 'muted') void this.listen();
    }
  }

  /** Cuts the agent off and gives the person the turn. */
  stopTalking(): void {
    if (!this.state.agentId) return;
    this.turn++;
    this.speaker.stop();
    void this.listen();
  }

  retry(): void {
    if (this.state.phase === 'error') this.again();
  }

  end(): void {
    if (this.state.phase === 'ended') return;
    this.turn++;
    this.speaker.stop();
    this.speaker.close();
    // At once, and again after a start that is still on its way.
    this.bridge.discard().catch(() => {});
    this.drop();
    this.set({ phase: 'ended', agentId: '' });
  }
}
