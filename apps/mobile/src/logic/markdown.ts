export interface Span {
  text: string;
  bold?: true;
  italic?: true;
  strike?: true;
  code?: true;
  /** Always a web address, checked before it gets here. */
  href?: string;
}
export type Block =
  | { kind: 'text' | 'heading' | 'quote'; spans: Span[] }
  | { kind: 'item'; mark: string; depth: number; done?: boolean; spans: Span[] }
  | { kind: 'code'; text: string }
  | { kind: 'table'; head: Span[][]; rows: Span[][][] }
  | { kind: 'rule' };

/** Model text is untrusted: only plain web addresses without a login in them can be opened. */
export function webAddress(address: string): string | undefined {
  try {
    const url = new URL(address);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export const hostOf = (href: string) => new URL(href).hostname.replace(/^www\./, '');

function shortened(href: string): string {
  const url = new URL(href);
  const path = (url.pathname + url.search).replace(/\/$/, '');
  return hostOf(href) + (path.length > 28 ? path.slice(0, 27) + '…' : path);
}

const token =
  /`([^`\n]+)`|\[([^[\]\n]*)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|(https?:\/\/(?:\([^\s()]*\)|[^\s()<>"'*`])+)|\*\*(?=\S)(.+?)\*\*(?!\*)|(?<![\p{L}\p{N}_])__(?=\S)(.+?)__(?![\p{L}\p{N}_])|~~(?=\S)(.+?)~~|\*(?=[^\s*])([^*\n]*[^\s*])\*|(?<![\p{L}\p{N}_])_(?=[^\s_])([^_\n]*[^\s_]|[^\s_])_(?![\p{L}\p{N}_])/gu;

export function spans(text: string, style: Omit<Span, 'text'> = {}): Span[] {
  const out: Span[] = [];
  const plain = (value: string) => {
    if (value) out.push({ ...style, text: value });
  };
  let at = 0;
  for (const found of text.matchAll(token)) {
    const [all, code, label, address, bare, strong, strong2, strike, soft, soft2] = found;
    plain(text.slice(at, found.index));
    at = found.index + all.length;
    if (code !== undefined) out.push({ ...style, text: code, code: true });
    else if (address !== undefined) {
      const href = webAddress(address);
      const named = label && label !== address ? label.replaceAll('**', '') : '';
      if (href) {
        out.push({ ...style, text: named || shortened(href), href });
        if (named) plain(` (${hostOf(href)})`);
      } else plain(named ? `${named} (${address})` : address);
    } else if (bare !== undefined) {
      const end = bare.replace(/[.,;:!?_]+$/, '');
      const href = webAddress(end);
      if (href) out.push({ ...style, text: shortened(href), href });
      plain(href ? bare.slice(end.length) : bare);
    } else if (strong ?? strong2)
      out.push(...spans((strong ?? strong2)!, { ...style, bold: true }));
    else if (strike) out.push(...spans(strike, { ...style, strike: true }));
    else out.push(...spans((soft ?? soft2)!, { ...style, italic: true }));
  }
  plain(text.slice(at));
  return out;
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((cell) => spans(cell.trim()));
const divider = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;

export function parseMarkdown(text: string): Block[] {
  const out: Block[] = [];
  let lines: string[] = [];
  let quote: string[] = [];
  const flush = () => {
    if (lines.length) out.push({ kind: 'text', spans: spans(lines.join('\n')) });
    if (quote.length) out.push({ kind: 'quote', spans: spans(quote.join('\n')) });
    lines = [];
    quote = [];
  };
  const all = text.replace(/\r\n?/g, '\n').split('\n');
  for (let index = 0; index < all.length; index++) {
    const line = all[index]!;
    const fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      flush();
      const code: string[] = [];
      while (++index < all.length && !all[index]!.trim().startsWith(fence)) code.push(all[index]!);
      out.push({ kind: 'code', text: code.join('\n') });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push({ kind: 'rule' });
      continue;
    }
    if (line.includes('|') && divider.test(all[index + 1] ?? '')) {
      flush();
      const head = cells(line);
      const rows: Span[][][] = [];
      index++;
      while (all[index + 1]?.includes('|')) rows.push(cells(all[++index]!));
      out.push({ kind: 'table', head, rows });
      continue;
    }
    const heading = /^\s{0,3}#{1,6}\s+(.*?)\s*#*$/.exec(line);
    if (heading) {
      flush();
      out.push({ kind: 'heading', spans: spans(heading[1]!) });
      continue;
    }
    const item = /^(\s*)(?:[-*+•]|(\d{1,9})[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(line);
    if (item) {
      flush();
      const [, indent = '', number, box, body = ''] = item;
      out.push({
        kind: 'item',
        mark: number ? number + '.' : '•',
        depth: Math.min(3, Math.floor(indent.replaceAll('\t', '  ').length / 2)),
        ...(box ? { done: box !== ' ' } : {}),
        spans: spans(body),
      });
      continue;
    }
    const quoted = /^\s*>\s?(.*)$/.exec(line);
    if (quoted) {
      if (lines.length) flush();
      quote.push(quoted[1]!);
      continue;
    }
    if (quote.length) flush();
    lines.push(line.trimEnd());
  }
  flush();
  return out;
}
