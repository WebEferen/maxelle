import type { HelpKind, ProactiveState } from '@maxelle/emotion';
import type { Workspace } from './types.js';

export type { ProactiveState } from '@maxelle/emotion';

/** A "Don't ask about this". The engine's state has no place for it. */
export interface Muted {
  key: string;
  at: string;
}
export type Proactive = ProactiveState & { muted: Muted[] };
/** The part that follows the person to their other devices. Signals and loops are not merged there. */
export type ProactiveChoices = Pick<Proactive, 'outcomes' | 'pins' | 'forgotten' | 'muted'>;

export const proactiveKeep = {
  signals: 1200,
  loops: 200,
  outcomes: 600,
  pins: 32,
  forgotten: 400,
  muted: 200,
} as const;

export const createProactive = (): Proactive => ({
  version: 1,
  consents: [],
  signals: [],
  loops: [],
  outcomes: [],
  pins: [],
  forgotten: [],
  muted: [],
});
export const proactiveOf = (state: Workspace): Proactive => state.proactive ?? createProactive();

/** What a refusal of this offer covers. Moving and lightening are one question to a person. */
export function mutedKeys(kind: HelpKind, subjects: readonly string[]): string[] {
  if (kind === 'focus') return ['focus'];
  const kinds = kind === 'move' || kind === 'lighten' ? ['move', 'lighten'] : [kind];
  return kinds.flatMap((name) => subjects.map((subject) => name + ':' + subject));
}
/** Forgetting a kind of help also takes back what was said about it before. */
export function mutedNow({ muted, forgotten }: Proactive): Set<string> {
  const gone = forgotten.filter((entry) => entry.scope === 'kind');
  return new Set(
    muted
      .filter(
        ({ key, at }) =>
          !gone.some((entry) => entry.key === key.split(':', 1)[0] && entry.at >= at),
      )
      .map((entry) => entry.key),
  );
}

export function choicesOf({ outcomes, pins, forgotten, muted }: Proactive): ProactiveChoices {
  return {
    outcomes,
    pins,
    // Switching a source off is about this device and must not erase another one.
    forgotten: forgotten.filter((entry) => entry.scope !== 'source'),
    muted,
  };
}
export function withChoices(current: Proactive, choices: ProactiveChoices): Proactive {
  return {
    ...current,
    ...choices,
    forgotten: [
      ...current.forgotten.filter((entry) => entry.scope === 'source'),
      ...choices.forgotten,
    ],
  };
}
const union = <T>(a: readonly T[], b: readonly T[], most: number): T[] =>
  [...new Map([...a, ...b].map((item) => [JSON.stringify(item), item])).values()].slice(-most);
/** Everything either device holds. The engine settles two versions of one record later. */
export const uniteChoices = (a: ProactiveChoices, b: ProactiveChoices): ProactiveChoices => ({
  outcomes: union(a.outcomes, b.outcomes, proactiveKeep.outcomes),
  pins: union(a.pins, b.pins, proactiveKeep.pins),
  forgotten: union(a.forgotten, b.forgotten, proactiveKeep.forgotten),
  muted: union(a.muted, b.muted, proactiveKeep.muted),
});
