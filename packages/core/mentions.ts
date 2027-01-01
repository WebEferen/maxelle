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
    const rest = text.slice(at + mark.length).toLowerCase();
    const match = known.find(
      ({ name }) => name && rest.startsWith(name) && wordEnd.test(rest.slice(name.length)),
    );
    if (match)
      spans.push({ start: at, end: at + mark.length + match.name.length, index: match.index });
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

/** The "@..." being typed right before the caret, if any. */
export function mentionQuery(value: string, caret: number) {
  const before = value.slice(0, caret);
  const found = /(?<![\p{L}\p{N}_.])@([\p{L}\p{N}_-]{0,60}(?: [\p{L}\p{N}_-]{0,30})?)$/u.exec(
    before,
  );
  return found ? { start: found.index, query: found[1] ?? '' } : null;
}

export function matchingAgents<T extends { name: string }>(agents: readonly T[], query: string) {
  const wanted = query.toLocaleLowerCase();
  return agents.filter((agent) => agent.name.toLocaleLowerCase().startsWith(wanted));
}

/** The "#..." being typed right before the caret, if any. Titles can be several words. */
export function chatQuery(value: string, caret: number) {
  const found = /(?<![\p{L}\p{N}_.&#])#(|[^#@\s][^#@\n]{0,59})$/u.exec(value.slice(0, caret));
  return found ? { start: found.index, query: found[1]! } : null;
}

/** The "&..." being typed right before the caret, which lists projects. "Smith & Co" names none. */
export function projectQuery(value: string, caret: number) {
  const found = /(?<![\p{L}\p{N}_.&#])&(|[^&@\s][^&@\n]{0,59})$/u.exec(value.slice(0, caret));
  return found ? { start: found.index, query: found[1]! } : null;
}

/**
 * The "!..." being typed right before the caret, which lists documents. A mark after a space is
 * also how some languages end a sentence, so the caller must not choose anything for a bare one.
 */
export function documentQuery(value: string, caret: number) {
  const found = /(?:^|\s)!(|[^!?.\s][^!\n]{0,59})$/u.exec(value.slice(0, caret));
  return found ? { start: caret - found[1]!.length - 1, query: found[1]! } : null;
}

/** The "/word" being typed right before the caret, if any. Paths and dates are left alone. */
export function slashQuery(value: string, caret: number) {
  const found = /(?:^|\s)\/([\p{L}\p{N}_-]{0,60})$/u.exec(value.slice(0, caret));
  return found ? { start: caret - found[1]!.length - 1, query: found[1]! } : null;
}
