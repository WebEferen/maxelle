/** A phone as far as the computer can tell: it syncs with the code and signs its answers. */
import type { Workspace } from '../../../packages/core/index.js';
import { createWorkspace } from '../../../packages/core/index.js';
import {
  addDecision,
  approvalKey,
  makeDecision,
  waitingCards,
  type Decision,
} from '../../../packages/core/decisions.js';
import { openQuestions } from '../../../packages/core/questions.js';
import { freshState, synchronize, type Send } from '../../../packages/sync/engine.js';
import { openKeys } from '../../../packages/sync/seal.js';
import type { FakeCloud } from './cloud.js';

export async function phone(cloud: FakeCloud, person: string, code: string, approval: string) {
  const keys = await openKeys(code);
  const send = ((request) => cloud.sync(person, request)) as Send;
  let workspace: Workspace = createWorkspace();
  let state = freshState();
  async function sync() {
    ({ workspace, state } = await synchronize(workspace, state, keys, send));
    return workspace;
  }
  return {
    sync,
    async change(edit: (workspace: Workspace) => Workspace) {
      await sync();
      workspace = edit(workspace);
      return sync();
    },
    waiting: async () => waitingCards(await sync()),
    /** Answers the first waiting card. */
    async answer(answer: string): Promise<Decision> {
      const [card] = waitingCards(await sync());
      const decision = await makeDecision(workspace, card!.roomId, card!.message.id, answer, [
        approvalKey(approval)!,
      ]);
      workspace = addDecision(workspace, decision!);
      await sync();
      return decision!;
    },
    /** Answers what a task that is still running asks. */
    async answerQuestion(answer: string): Promise<string> {
      const [question] = openQuestions(await sync());
      const decision = await makeDecision(workspace, question!.roomId, question!.id, answer, [
        approvalKey(approval)!,
      ]);
      workspace = addDecision(workspace, decision!);
      await sync();
      return question!.text;
    },
    questions: async () => openQuestions(await sync()),
    /** The same signed answer once more, as a copy of an old message would bring it. */
    async repeat(decision: Decision) {
      await sync();
      workspace = addDecision(workspace, decision);
      await sync();
    },
  };
}
