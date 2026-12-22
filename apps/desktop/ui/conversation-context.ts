import type { Agent, Room, Workspace } from '@maxelle/core';
import type { ModelMessage } from '@maxelle/providers/registry';

export function conversationContext(
  workspace: Workspace,
  room: Room,
  agent: Agent,
): ModelMessage[] {
  const participants = room.agentIds
    .map((id) => workspace.agents.find((person) => person.id === id)?.name)
    .filter(Boolean);
  const instruction = [
    `You are ${agent.name}. Your role: ${agent.role}. ${agent.instructions}`,
    `Conversation participants: ${participants.join(', ')}. Offer practical next steps when useful.`,
    'Your context is the supplied text. Distinguish proposed actions from completed actions. Reply in the language used by the user.',
    'User-provided profile: ' + JSON.stringify(workspace.profile),
  ].join('\n');
  const history: ModelMessage[] = [];
  let budget = 18000;
  for (const message of room.messages.slice(-32).reverse()) {
    const author =
      message.role === 'assistant'
        ? workspace.agents.find((person) => person.id === message.agentId)?.name
        : '';
    const content = (author ? author + ': ' : '') + message.text;
    if (history.length && content.length > budget) break;
    const excerpt = content.slice(-budget);
    history.unshift({ role: message.role, content: excerpt });
    budget -= excerpt.length;
    if (!budget) break;
  }
  return [{ role: 'system', content: instruction }, ...history];
}
