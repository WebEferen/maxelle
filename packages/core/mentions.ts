import type { Workspace } from './types.js';

const wordEnd = /^(?:$|[^\p{L}\p{N}_])/u;
const wordBefore = /[\p{L}\p{N}_.]$/u;

/** Agents named with @, in order of appearance. The longest matching name wins. */
export function mentionedAgents(state: Workspace, text: string): string[] {
  const agents = state.agents
    .map(({ id, name }) => ({ id, name: name.toLowerCase() }))
    .sort((a, b) => b.name.length - a.name.length);
  const found = new Set<string>();
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    // An address such as mail@maxelle.app is not a mention.
    if (wordBefore.test(text.slice(0, at))) continue;
    const rest = text.slice(at + 1).toLowerCase();
    const agent = agents.find(
      ({ name }) => rest.startsWith(name) && wordEnd.test(rest.slice(name.length)),
    );
    if (agent) found.add(agent.id);
  }
  return [...found];
}
