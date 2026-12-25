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
  if (!chips.length || !escaped.includes('#')) return escaped;
  const titles = chips.map((chip) => escapeText(chip.title));
  return escaped
    .split(/(<[^>]*>)/)
    .map((part, index) => {
      if (index % 2) return part;
      let marked = '';
      let from = 0;
      for (const span of mentionSpans(part, titles, '#')) {
        // "&#39;" is an escaped apostrophe, not a chat.
        if (part[span.start - 1] === '&') continue;
        marked += part.slice(from, span.start) + chips[span.index]!.html;
        from = span.end;
      }
      return marked + part.slice(from);
    })
    .join('');
}
