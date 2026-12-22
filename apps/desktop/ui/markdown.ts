import { button, escapeText } from '@maxelle/design-system';
import { highlightMentions } from './mention-text.js';

/**
 * Model text is untrusted. Everything is escaped before any tag is added, only the tags
 * written here exist in the result, and no link ever becomes an element.
 */
function inline(escaped: string, names: readonly string[]): string {
  return escaped
    .split(/(`[^`\n]+`)/)
    .map((part, index) =>
      index % 2
        ? '<code>' + part.slice(1, -1) + '</code>'
        : highlightMentions(
            part
              .replace(/\[([^[\]\n]*)\]\(([^()\s]*)\)/g, (_, label: string, address: string) =>
                !label || label === address ? address : label + ' (' + address + ')',
              )
              .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>'),
            names,
          ),
    )
    .join('');
}

const listItem = /^(\s*)(?:[-*+]|(\d{1,9})[.)])\s+(.*)$/;

/** `id` keeps the Copy buttons of different messages apart. */
export function renderMarkdown(text: string, id: string, names: readonly string[] = []): string {
  const out: string[] = [];
  let paragraph: string[] = [];
  let items: string[] = [];
  let list: 'ul' | 'ol' = 'ul';
  let first = 1;
  let code: string[] | null = null;
  let blocks = 0;
  const inlineText = (value: string) => inline(escapeText(value), names);
  const flush = () => {
    if (paragraph.length) out.push('<p>' + paragraph.join('<br>') + '</p>');
    if (items.length)
      out.push(
        (list === 'ol' ? '<ol start="' + first + '">' : '<ul>') +
          items.join('') +
          '</' +
          list +
          '>',
      );
    paragraph = [];
    items = [];
  };
  const closeCode = () => {
    out.push(
      '<div class="md-code">' +
        button({
          label: 'Copy',
          variant: 'ghost',
          attrs: {
            'data-action': 'copy-code',
            'data-id': id + ':' + blocks++,
            'aria-label': 'Copy code',
          },
        }) +
        '<pre tabindex="0"><code>' +
        escapeText(code?.join('\n')) +
        '</code></pre></div>',
    );
    code = null;
  };
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*```/.test(line)) {
      if (code) closeCode();
      else {
        flush();
        code = [];
      }
      continue;
    }
    if (code) {
      code.push(line);
      continue;
    }
    if (!line.trim()) {
      // A blank line between items does not end the list.
      if (paragraph.length) flush();
      continue;
    }
    const item = listItem.exec(line);
    if (item) {
      const [, indent = '', number, body = ''] = item;
      const kind = number ? 'ol' : 'ul';
      if (paragraph.length || (items.length && kind !== list && !indent)) flush();
      if (!items.length) {
        list = kind;
        first = Number(number ?? 1);
      }
      items.push((indent ? '<li class="md-sub">' : '<li>') + inlineText(body) + '</li>');
      continue;
    }
    if (items.length) flush();
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      out.push('<p><strong>' + inlineText(heading[1] ?? '') + '</strong></p>');
      continue;
    }
    paragraph.push(inlineText(line));
  }
  if (code) closeCode();
  flush();
  return out.join('');
}

/** The person's own words stay literal; only runs of blank lines collapse. */
export function renderPlain(text: string, names: readonly string[] = []): string {
  return text
    .trim()
    .split(/\n(?:[ \t\r]*\n)+/)
    .map((part) => '<p>' + highlightMentions(escapeText(part), names) + '</p>')
    .join('');
}
