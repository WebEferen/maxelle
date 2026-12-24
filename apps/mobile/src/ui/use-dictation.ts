import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, Keyboard, Platform } from 'react-native';
import { dictation, heard, written } from '../logic/dictation';
import { useServices, useWorkspace } from '../services/context';

export const dictationLimit = 2 * 60_000;

export type DictationPhase = 'idle' | 'starting' | 'downloading' | 'listening' | 'finishing';

export const dictationStatus: Record<DictationPhase, string> = {
  idle: '',
  starting: 'Starting the microphone',
  downloading: 'Getting this language ready. Your phone downloads it once.',
  listening: 'Listening. Speech stays on this phone.',
  finishing: 'Finishing',
};

interface Session {
  control?: { stop(): void; cancel(): void };
  timer?: ReturnType<typeof setTimeout>;
}

/** Writes what the person says after what the field holds. It never sends. */
export function useDictation(
  text: string,
  write: (text: string) => void,
  limit: number,
  fail: (problem: string) => void,
) {
  const { speech } = useServices();
  const language = useWorkspace().settings.dictation ?? '';
  const [phase, setPhase] = useState<DictationPhase>('idle');
  const [level, setLevel] = useState(0);
  const session = useRef<Session>(undefined);

  const over = () => {
    clearTimeout(session.current?.timer);
    session.current = undefined;
    setPhase('idle');
    setLevel(0);
  };
  /** Drops the session at once. What it already wrote stays. */
  const cancel = useCallback(() => {
    session.current?.control?.cancel();
    over();
  }, []);
  const finish = (mine: Session) => {
    if (!mine.control) return cancel();
    setPhase('finishing');
    clearTimeout(mine.timer);
    mine.timer = setTimeout(cancel, 5000);
    mine.control.stop();
  };

  const start = async () => {
    const mine: Session = {};
    session.current = mine;
    Keyboard.dismiss();
    fail('');
    setPhase('starting');
    const refused = await speech.allow(language).catch(() => 'Dictation did not start.');
    if (session.current !== mine) return;
    if (refused) {
      over();
      return fail(refused);
    }
    let now = dictation(text);
    mine.timer = setTimeout(() => finish(mine), dictationLimit);
    mine.control = speech.start(language, (event) => {
      if (session.current !== mine) return;
      if (event.type === 'words') {
        now = heard(now, event.text, event.final);
        write(written(now, limit));
      } else if (event.type === 'level') setLevel(event.level);
      else if (event.type === 'end') {
        over();
        if (event.problem) fail(event.problem);
      } else {
        setPhase(event.type);
        // Android reads the live region by itself.
        if (event.type === 'listening' && Platform.OS === 'ios')
          AccessibilityInfo.announceForAccessibility(dictationStatus.listening);
      }
    });
  };

  useFocusEffect(useCallback(() => cancel, [cancel]));
  useEffect(() => {
    const state = AppState.addEventListener('change', (next) => {
      // Android goes to the background for its own permission question, before there is a control.
      if (next === 'background' && session.current?.control) cancel();
    });
    return () => {
      state.remove();
      cancel();
    };
  }, [cancel]);

  return {
    available: speech.available,
    phase,
    level,
    cancel,
    toggle: () => {
      const current = session.current;
      if (!current) void start();
      else if (phase === 'finishing') cancel();
      else finish(current);
    },
  };
}
