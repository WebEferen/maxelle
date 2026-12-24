export type SpeechEvent =
  | { type: 'downloading' }
  | { type: 'listening' }
  | { type: 'words'; text: string; final: boolean }
  | { type: 'level'; level: number }
  | { type: 'end'; problem?: string };

/** Speech to text that stays on the phone. */
export interface Speech {
  /** False where the phone cannot do it, so there is no button. */
  available: boolean;
  /** Asks for permission when needed. Gives why it cannot listen, or nothing. */
  allow(language: string): Promise<string>;
  /** Only one at a time. An empty language is the phone's own. */
  start(language: string, on: (event: SpeechEvent) => void): { stop(): void; cancel(): void };
}

/** What a field holds while speech is added to it. */
export interface Dictated {
  typed: string;
  /** Sentences that will not change any more. */
  said: string;
  /** The words still being worked out. */
  guess: string;
}

const join = (before: string, after: string) =>
  !before || !after || /\s$/.test(before) || /^\s/.test(after)
    ? before + after
    : `${before} ${after}`;

export const dictation = (typed: string): Dictated => ({ typed, said: '', guess: '' });

export const heard = (now: Dictated, text: string, final: boolean): Dictated =>
  final ? { ...now, said: join(now.said, text), guess: '' } : { ...now, guess: text };

export function written({ typed, said, guess }: Dictated, limit: number): string {
  const spoken = join(said, guess).trimStart();
  return spoken ? join(typed, spoken).slice(0, Math.max(limit, typed.length)) : typed;
}
