import { button, escapeText } from '@maxelle/design-system';
import { highlightMentions } from './mention-text.js';

/**
 * Model text is untrusted. Everything is escaped before any tag is added, only the tags
 * written here exist in the result. A link shows where it leads and opens only on a click.
 */
const bare = /https?:\/\/(?:\([^\s()\0]*\)|(?!&(?:quot|#39|#x27|lt|gt);)[^\s()*\0])+/g;

function anchor(address: string, label = ''): string | undefined {
  try {
    const url = new URL(address.replaceAll('&amp;', '&'));
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return undefined;
    const host = url.hostname.replace(/^www\./, '');
    const path = (url.pathname + url.search).replace(/\/$/, '');
    // A bare address is shortened, the whole of it is in the title.
    const shown = label || escapeText(host + (path.length > 28 ? path.slice(0, 27) + '…' : path));
    return `<a class="md-link" href="${escapeText(url.href)}" title="${escapeText(url.href)}" rel="noreferrer">${shown}</a>${label ? ` <small class="md-host">${escapeText(host)}</small>` : ''}`;
  } catch {
    return undefined;
  }
}

/** Sets links aside, so nothing that formats the text can touch an address. */
function withLinks(escaped: string, format: (text: string) => string): string {
  const links: string[] = [];
  const keep = (html: string) => `\0${links.push(html) - 1}\0`;
  const text = escaped
    .replaceAll('\0', '')
    .replace(
      /\[([^[\]\n]*)\]\(((?:[^()\s]|\([^()\s]*\))*)\)/g,
      (_, label: string, address: string) => {
        const same = !label || label === address;
        const html = anchor(address, same ? '' : label.replaceAll('**', ''));
        return html ? keep(html) : same ? address : `${label} (${address})`;
      },
    )
    .replace(bare, (found) => {
      const address = found.replace(/[.,;:!?_]+$/, '');
      const html = anchor(address);
      return html ? keep(html) + found.slice(address.length) : found;
    });
  return format(text).replace(/\0(\d+)\0/g, (_, index: string) => links[Number(index)] ?? '');
}

function inline(escaped: string, names: readonly string[]): string {
  return escaped
    .split(/(`[^`\n]+`)/)
    .map((part, index) =>
      index % 2
        ? '<code>' + part.slice(1, -1) + '</code>'
        : withLinks(part, (text) =>
            highlightMentions(text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>'), names),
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
    .map(
      (part) =>
        '<p>' + withLinks(escapeText(part), (text) => highlightMentions(text, names)) + '</p>',
    )
    .join('');
}
