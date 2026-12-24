import { requireOptionalNativeModule, type NativeModule } from 'expo';
import type { Speech, SpeechEvent } from '../logic/dictation';

type Heard = SpeechEvent & { id: number };

declare class Dictation extends NativeModule<{ onDictation: (event: Heard) => void }> {
  available: boolean;
  allow(language: string): Promise<string>;
  start(id: number, language: string): Promise<void>;
  stop(): Promise<void>;
  cancel(): Promise<void>;
}

/** Absent on the web and in Expo Go. */
const native = requireOptionalNativeModule<Dictation>('MaxelleDictation');

let id = 0;
let current: ((event: SpeechEvent) => void) | undefined;
native?.addListener('onDictation', ({ id: from, ...event }) => {
  if (from !== id) return;
  const on = current;
  if (event.type === 'end') current = undefined;
  on?.(event);
});

export const speech: Speech = {
  available: native?.available ?? false,
  allow: async (language) => (await native?.allow(language)) ?? '',
  start(language, on) {
    current?.({ type: 'end' });
    const mine = ++id;
    current = on;
    native?.start(mine, language).catch((reason: unknown) => {
      if (mine === id) current?.({ type: 'end', problem: String(reason) });
    });
    return {
      stop: () => void (mine === id && native?.stop()),
      cancel: () => {
        if (mine !== id) return;
        current = undefined;
        void native?.cancel();
      },
    };
  },
};
