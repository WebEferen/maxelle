import type { Workspace } from './types.js';

const wordEnd = /^(?:$|[^\p{L}\p{N}_])/u;
const wordBefore = /[\p{L}\p{N}_.]$/u;

/** Where each "@Name" sits in the text. The longest matching name wins. */
export function mentionSpans(text: string, names: readonly string[], mark = '@') {
  const known = names
    .map((name, index) => ({ index, name: name.toLowerCase() }))
    .sort((a, b) => b.name.length - a.name.length);
  const spans: { start: number; end: number; index: number }[] = [];
  for (let at = text.indexOf(mark); at !== -1; at = text.indexOf(mark, at + 1)) {
    // An address such as mail@maxelle.app is not a mention.
    if (wordBefore.test(text.slice(0, at))) continue;
    const rest = text.slice(at + 1).toLowerCase();
    const match = known.find(
      ({ name }) => name && rest.startsWith(name) && wordEnd.test(rest.slice(name.length)),
    );
    if (match) spans.push({ start: at, end: at + 1 + match.name.length, index: match.index });
  }
  return spans;
}

/** Agents named with @, in order of appearance. */
export function mentionedAgents(state: Workspace, text: string): string[] {
  const spans = mentionSpans(
    text,
    state.agents.map((agent) => agent.name),
  );
  return [...new Set(spans.map((span) => state.agents[span.index]!.id))];
}
