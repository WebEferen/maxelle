import type { ChatMention } from '@maxelle/core';
import { useRouter } from 'expo-router';
import { useServices } from '../services/context';
import type { Picked } from '../logic/attachments';
import { say } from '../logic/chat';

/** Says something, then lets the agents answer. An empty room starts a new conversation. */
export function useSay() {
  const { store, answer, attach, files: kept } = useServices();
  const router = useRouter();
  return async (
    roomId: string,
    text: string,
    agentId?: string,
    inPlace = false,
    picked: readonly Picked[] = [],
    mentions: ChatMention[] = [],
  ) => {
    const files = await attach(picked);
    let said: ReturnType<typeof say> | undefined;
    try {
      await store.update((workspace) => {
        said = say(workspace, roomId, text, agentId, files, mentions);
        return said.workspace;
      });
    } catch (error) {
      kept.remove(files.map((file) => file.id));
      throw error;
    }
    if (!said) return;
    const open = { pathname: '/chat/[id]', params: { id: said.roomId } } as const;
    if (inPlace) router.replace(open);
    else if (!roomId) router.push(open);
    void answer(said.roomId, said.answering);
  };
}
