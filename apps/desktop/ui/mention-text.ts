import { mentionSpans } from '@maxelle/core';
import { escapeText } from '@maxelle/design-system';

/** Marks "@Name" for known agents in already escaped text, leaving any tags alone. */
export function highlightMentions(escaped: string, names: readonly string[]): string {
  if (!names.length || !escaped.includes('@')) return escaped;
  const known = names.map(escapeText);
  return escaped
    .split(/(<[^>]*>)/)
    .map((part, index) => {
      if (index % 2) return part;
      let marked = '';
      let from = 0;
      for (const { start, end } of mentionSpans(part, known)) {
        marked +=
          part.slice(from, start) + '<span class="mention">' + part.slice(start, end) + '</span>';
        from = end;
      }
      return marked + part.slice(from);
    })
    .join('');
}

/** Puts the chip of a named chat in place of its "#Title" in already escaped text. */
export function highlightChats(
  escaped: string,
  chips: readonly { title: string; html: string }[],
): string {
  if (!chips.length || !/#|&amp;/.test(escaped)) return escaped;
  const titles = chips.map((chip) => escapeText(chip.title));
  return escaped
    .split(/(<[^>]*>)/)
    .map((part, index) => {
      if (index % 2) return part;
      let marked = '';
      let from = 0;
      const projects = mentionSpans(part, titles, '&amp;');
      const chats = mentionSpans(part, titles, '#').filter(
        ({ start, end }) =>
          // "&#39;" is an escaped apostrophe, not a chat.
          part[start - 1] !== '&' && !projects.some((span) => start < span.end && end > span.start),
      );
      for (const span of [...projects, ...chats].sort((a, b) => a.start - b.start)) {
        marked += part.slice(from, span.start) + chips[span.index]!.html;
        from = span.end;
      }
      return marked + part.slice(from);
    })
    .join('');
}
