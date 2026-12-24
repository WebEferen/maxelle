import type { Device, Workspace } from './types.js';

/** Something running on a computer that cannot go on without the person. */
export interface TaskQuestion {
  id: string;
  roomId: string;
  agentId: string;
  title: string;
  text: string;
  choices: { value: string; label: string }[];
  at: string;
  /** The computer that asks, and the only one that can take the answer. */
  by: Device;
}

/** A task ends after 20 minutes, so nothing asked longer ago can still be answered. */
export const questionLife = 25 * 60_000;

export const openQuestions = (state: Workspace, now = new Date()): TaskQuestion[] =>
  (state.questions ?? [])
    .filter(
      (question) =>
        now.getTime() - Date.parse(question.at) < questionLife &&
        state.rooms.some((room) => room.id === question.roomId),
    )
    .sort((a, b) => b.at.localeCompare(a.at));

export const askQuestion = (state: Workspace, question: TaskQuestion): Workspace => ({
  ...state,
  questions: [...(state.questions ?? []).filter(({ id }) => id !== question.id), question].slice(
    -20,
  ),
});

export const closeQuestion = (state: Workspace, id: string): Workspace =>
  state.questions?.some((question) => question.id === id)
    ? { ...state, questions: state.questions.filter((question) => question.id !== id) }
    : state;

/** The words of a browser or computer task that stopped to ask, the same everywhere. */
export const runQuestion = (kind: 'approve' | 'hand-over') =>
  kind === 'hand-over'
    ? {
        title: 'Your turn',
        choices: [
          { value: 'allow', label: 'Done, go on' },
          { value: 'decline', label: 'I can’t' },
        ],
      }
    : {
        title: 'May I?',
        choices: [
          { value: 'allow', label: 'Allow' },
          { value: 'decline', label: 'Don’t' },
        ],
      };

const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(value);
const short = (value: unknown, max: number) =>
  typeof value === 'string' ? value.slice(0, max) : '';

/** One that cannot be read is left out, and the workspace still opens. */
export function decodeQuestions(value: unknown): TaskQuestion[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-20).flatMap((entry) => {
    const v = (entry ?? {}) as Record<string, unknown>;
    const { id, roomId, agentId } = v;
    const by = (v.by ?? {}) as Record<string, unknown>;
    const at = short(v.at, 40);
    const choices = (Array.isArray(v.choices) ? v.choices : []).slice(0, 6).flatMap((choice) => {
      const { value, label } = (choice ?? {}) as Record<string, unknown>;
      return isId(value) && typeof label === 'string' ? [{ value, label: short(label, 80) }] : [];
    });
    if (!isId(id) || !isId(roomId) || !isId(agentId) || !isId(by.id)) return [];
    if (!choices.length || Number.isNaN(Date.parse(at))) return [];
    return [
      {
        id,
        roomId,
        agentId,
        title: short(v.title, 120),
        text: short(v.text, 4000),
        choices,
        at,
        by: { id: by.id, name: short(by.name, 80) },
      },
    ];
  });
}
