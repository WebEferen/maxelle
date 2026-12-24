import type { VoiceEvent, VoiceSession } from './voice.js';

export interface FakeVoice extends VoiceSession {
  emit(event: VoiceEvent): void;
  token: string;
  heard: string[];
  said: string[];
  answered: string[];
  paused: number;
  ended: boolean;
}

/** Sessions of the cloud voice that do only what a test tells them. */
export function fakeVoices() {
  const made: FakeVoice[] = [];
  const all = {
    fail: false,
    made,
    last: () => made.at(-1)!,
    session(emit: (event: VoiceEvent) => void): VoiceSession {
      const voice: FakeVoice = {
        emit,
        token: '',
        heard: [],
        said: [],
        answered: [],
        paused: 0,
        ended: false,
        async start(token) {
          if (all.fail) throw new Error('unreachable');
          voice.token = token;
        },
        audio: (chunk) => void voice.heard.push(chunk),
        pause: () => void voice.paused++,
        say: (words) => void voice.said.push(words),
        answer: (_id, _name, result) => void voice.answered.push(result),
        end: () => void (voice.ended = true),
        minutesUsed: () => 0,
      };
      made.push(voice);
      return voice;
    },
  };
  return all;
}
