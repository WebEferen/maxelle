import { escapeText } from '@maxelle/design-system';

const pattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Marks "@Name" for known agents in already escaped text, leaving any tags alone. */
export function highlightMentions(escaped: string, names: readonly string[]): string {
  if (!names.length || !escaped.includes('@')) return escaped;
  const known = names
    .map((name) => pattern(escapeText(name)))
    .sort((a, b) => b.length - a.length)
    .join('|');
  const mention = new RegExp(`(?<![\\p{L}\\p{N}_@.])@(?:${known})(?![\\p{L}\\p{N}_])`, 'giu');
  return escaped
    .split(/(<[^>]*>)/)
    .map((part, index) =>
      index % 2 ? part : part.replace(mention, '<span class="mention">$&</span>'),
    )
    .join('');
}

/** The "@..." being typed right before the caret, if any. */
export function mentionQuery(value: string, caret: number) {
  const before = value.slice(0, caret);
  const found = /(?<![\p{L}\p{N}_@.])@([\p{L}\p{N}_-]{0,60}(?: [\p{L}\p{N}_-]{0,30})?)$/u.exec(
    before,
  );
  return found ? { start: found.index, query: found[1] ?? '' } : null;
}

export function matchingAgents<T extends { name: string }>(agents: readonly T[], query: string) {
  const wanted = query.toLocaleLowerCase();
  return agents.filter((agent) => agent.name.toLocaleLowerCase().startsWith(wanted));
}
