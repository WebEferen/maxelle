/** Markdown cut into the blocks a person edits one at a time. Nothing outside a block moves. */
import { Marked, type Token, type Tokens } from 'marked';

const escape = (text: string) => text.replace(/[&<>"']/g, (sign) => `&#${sign.charCodeAt(0)};`);

const markdown = new Marked({
  gfm: true,
  renderer: {
    // What is written here is text. Markup in it is shown, never run, and nothing is fetched.
    html: ({ text }) => escape(text),
    image: ({ text, href }) => `<span class="tx-image">Image: ${escape(text || href)}</span>`,
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens);
      return /^(?:https?|mailto):/i.test(href)
        ? `<a class="md-link" href="${escape(href)}" title="${escape(href)}" rel="noreferrer">${label}</a>`
        : `${label} <small>(${escape(href)})</small>`;
    },
    checkbox: ({ checked }) =>
      `<input type="checkbox" class="tx-task" aria-label="Done"${checked ? ' checked' : ''}> `,
  },
});

export interface Block {
  /** Where its text starts and ends in the source. */
  start: number;
  end: number;
  type: string;
  html: string;
}

export function blocks(source: string): Block[] {
  const tokens = markdown.lexer(source);
  const found: Block[] = [];
  let at = 0;
  for (const token of tokens) {
    const raw = token.raw.replace(/\n+$/, '');
    if (token.type === 'space' || !raw) continue;
    const start = source.indexOf(raw, at);
    // The lexer changed what it read, so the whole text is edited as one.
    if (start < 0) return [whole(source)];
    at = start + raw.length;
    found.push({ start, end: at, type: kindOf(token), html: render(token, tokens) });
  }
  return found;
}
const whole = (source: string): Block => ({
  start: 0,
  end: source.length,
  type: 'paragraph',
  html: markdown.parser(markdown.lexer(source)),
});
const kindOf = (token: Token): string =>
  token.type === 'heading' ? 'heading-' + (token as Tokens.Heading).depth : token.type;
function render(token: Token, all: Token[] & { links?: object }): string {
  if (token.type === 'def') return `<p class="tx-def">${escape(token.raw.trim())}</p>`;
  return markdown.parser(Object.assign([token], { links: all.links ?? {} }) as never);
}

const task = /^(\s*(?:>\s*)*(?:[-*+]|\d{1,9}[.)])\s+\[)([ xX])(\])/;
/** Ticks or clears the box of one task, counted within its block. Code fences do not count. */
export function toggleTask(block: string, wanted: number): string {
  let at = 0;
  let fence = '';
  return block
    .split('\n')
    .map((line) => {
      const mark = /^\s*(```+|~~~+)/.exec(line)?.[1];
      if (mark) fence = fence ? (mark.startsWith(fence) ? '' : fence) : mark;
      if (fence || !task.test(line) || at++ !== wanted) return line;
      return line.replace(task, (_, open: string, state: string, close: string) =>
        state === ' ' ? `${open}x${close}` : `${open} ${close}`,
      );
    })
    .join('\n');
}

/** What Enter continues a list or a quote with, and nothing for an ordinary line. */
export function continuation(line: string): { prefix: string; empty: boolean } | undefined {
  const found = /^(\s*)(?:([-*+])|(\d{1,9})([.)])|(>))(\s+)(\[[ xX]\]\s+)?(.*)$/.exec(line);
  if (!found) return undefined;
  const [, indent, bullet, number, stop, quote, space, box, rest] = found;
  const mark = bullet ?? quote ?? `${Number(number) + 1}${stop}`;
  return { prefix: indent + mark + space + (box ? '[ ] ' : ''), empty: !rest };
}
