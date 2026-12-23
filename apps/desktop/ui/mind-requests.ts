import * as engine from '@maxelle/emotion';
import {
  assistantOf,
  deleteRoomGroup,
  forgetActions,
  mindOf,
  patchAssistant,
  quietHabit,
  removeAutomation,
  renameRoomGroup,
  saveAutomation,
  saveMemory,
  type MindRequest,
  type Workspace,
} from '@maxelle/core';
import { forgetNote, routineContext } from './assistant.js';
import { forgetLearned } from './proactive.js';

/** Does on this computer what was asked on another device. Unknown ids change nothing. */
export function applyMindRequest(
  state: Workspace,
  request: MindRequest,
  now = new Date(),
): Workspace {
  const routines = engine.detectRoutines(routineContext(state, now), now);
  const node = mindOf(state, { routines }, now).nodes.find((entry) => entry.id === request.node);
  const found = node?.actions.find((entry) =>
    request.kind === 'correct' ? entry.text !== undefined : forgetActions.includes(entry.action),
  );
  if (!found) return state;
  const { action, id } = found;
  if (request.kind === 'correct') {
    if (action === 'assist-note-edit') {
      const note = assistantOf(state).memory.find((entry) => entry.id === id)!;
      return saveMemory(state, { id, scope: note.scope, text: request.text }, now);
    }
    if (action === 'thread-rename-group') return renameRoomGroup(state, id, request.text);
    const item = state.automations!.find((entry) => entry.id === id)!;
    return saveAutomation(state, { ...item, instruction: request.text }, now);
  }
  if (action === 'assist-note-delete') return forgetNote(state, id, now);
  if (action === 'assist-habit-no') return quietHabit(state, id);
  if (action === 'automation-delete') return removeAutomation(state, id);
  if (action === 'thread-delete-group') return deleteRoomGroup(state, id);
  if (action === 'assist-loop-forget') return forgetLearned(state, { record: id }, now);
  if (action === 'assist-help-forget')
    return forgetLearned(state, { kind: id as engine.HelpKind }, now);
  const { routines: saved, briefs } = assistantOf(state);
  return patchAssistant(state, {
    routines: engine.forgetRoutine(saved, id),
    briefs: briefs.filter((brief) => brief.routineId !== id),
  });
}
