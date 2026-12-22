import { useRouter } from 'expo-router';
import { useServices } from '../services/context';
import { say } from '../logic/chat';

/** Says something, then lets the agents answer. An empty room starts a new conversation. */
export function useSay() {
  const { store, replier } = useServices();
  const router = useRouter();
  return async (roomId: string, text: string, agentId?: string, inPlace = false) => {
    let said: ReturnType<typeof say> | undefined;
    await store.update((workspace) => {
      said = say(workspace, roomId, text, agentId);
      return said.workspace;
    });
    if (!said) return;
    const open = { pathname: '/chat/[id]', params: { id: said.roomId } } as const;
    if (inPlace) router.replace(open);
    else if (!roomId) router.push(open);
    void replier.answer(said.roomId, said.answering);
  };
}
