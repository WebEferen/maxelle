// Loaded only when a document is opened or made. See desk.ts.
import {
  blankDocumentBytes,
  commandForSlot,
  composeFontOrigins,
  createDocxEditor,
  type Editor,
} from '@docx-editor.dev/core';
import { packagedFonts } from '@docx-editor.dev/fonts';
import { fold, smallestChange, type DocumentEdit } from '@maxelle/core';
import { Marked, type Token, type Tokens } from 'marked';

export interface Line {
  id: string;
  text: string;
}
export type Applied = 'done' | 'changed-meanwhile';
type Command = Parameters<Editor['exec']>[0];
type Point = { blockId: string; offset: number };

const escape = (text: string) => text.replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`);
const markdown = new Marked({
  gfm: true,
  renderer: {
    table({ header, rows }) {
      const cell = (tokens: Token[], tag: string) =>
        `<${tag} style="border:1px solid #808080;text-align:left">${this.parser.parseInline(tokens)}</${tag}>`;
      const row = (cells: Tokens.TableCell[], tag: string) =>
        `<tr>${cells.map(({ tokens }) => cell(tokens, tag)).join('')}</tr>`;
      return `<table style="border-collapse:collapse">${row(header, 'th')}${rows.map((cells) => row(cells, 'td')).join('')}</table>`;
    },
    // What an agent writes is text. Markup in it is shown, never run.
    html: ({ text }) => escape(text),
    image: ({ text }) => escape(text),
    // Its size comes from the style of the document, set after it is in.
    heading({ tokens }) {
      return `<p>${this.parser.parseInline(tokens)}</p>`;
    },
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens);
      return /^(?:https?|mailto):/i.test(href) ? `<a href="${escape(href)}">${label}</a>` : label;
    },
  },
});

/** The words of one plain paragraph, or nothing when the Markdown holds more than that. */
function plainLine(content: string): string | undefined {
  const tokens = markdown.lexer(content).filter(({ type }) => type !== 'space');
  if (tokens.length !== 1 || tokens[0]!.type !== 'paragraph') return undefined;
  const parts = (tokens[0] as Tokens.Paragraph).tokens;
  return parts.every(({ type }) => type === 'text' || type === 'escape')
    ? parts.map((part) => ('text' in part ? unescape(String(part.text)) : '')).join('')
    : undefined;
}
const unescape = (text: string) =>
  text.replace(
    /&(amp|lt|gt|quot|#39);/g,
    (_, name: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"' })[name] ?? "'",
  );

/** The style each top-level paragraph should have. Lists and tables keep what they came with. */
function styles(tokens: readonly Token[]): (string | undefined)[] {
  return tokens.flatMap((token): (string | undefined)[] => {
    if (token.type === 'space' || token.type === 'def') return [];
    if (token.type === 'heading') return ['Heading' + (token as Tokens.Heading).depth];
    if (token.type === 'paragraph') return ['Normal'];
    if (token.type === 'list') return (token as Tokens.List).items.flatMap(listLines);
    if (token.type === 'table') {
      const { header, rows } = token as Tokens.Table;
      return Array.from({ length: header.length * (rows.length + 1) }, () => undefined);
    }
    return [undefined];
  });
}
const listLines = (item: Tokens.ListItem): undefined[] => [
  undefined,
  ...item.tokens.flatMap((token) =>
    token.type === 'list' ? (token as Tokens.List).items.flatMap(listLines) : [],
  ),
];

const toggles = [
  'text.bold',
  'text.italic',
  'text.underline',
  'list.bullet',
  'list.numbered',
] as const;
export type Tool = (typeof toggles)[number] | 'history.undo' | 'history.redo' | 'table.insert';

/** A Word document from the Markdown an agent wrote or the person brought. */
export async function wordFrom(content: string, language: string): Promise<Uint8Array> {
  const writer = new Writer(
    undefined,
    { author: 'Maxelle', language },
    { changed() {}, moved() {} },
  );
  try {
    await writer.ready();
    const session = writer.session(writer.lines());
    session.apply({ kind: 'insert', from: 0, to: 0, content });
    session.end();
    return await writer.save();
  } finally {
    writer.close();
  }
}

/** The text of a Word file somebody brought. Fails when it is not one. */
export async function readWord(data: Uint8Array): Promise<string> {
  const writer = new Writer(data, { author: '', language: 'en' }, { changed() {}, moved() {} });
  try {
    await writer.ready();
    return writer.text();
  } finally {
    writer.close();
  }
}

export interface WriterEvents {
  /** The document is different now. */
  changed(): void;
  /** What the bar shows may be different now. */
  moved(): void;
}

export class Writer {
  readonly kind = 'document';
  readonly editor: ReturnType<typeof createDocxEditor>;
  readonly #free: () => void;

  /** Where it is drawn. It works off the page too, so an agent can write in a closed document. */
  readonly place = document.createElement('div');

  constructor(
    data: Uint8Array | undefined,
    { author, language }: { author: string; language: string },
    events: WriterEvents,
  ) {
    const origins = [packagedFonts()];
    const editor = createDocxEditor({
      document: data ?? blankDocumentBytes({ language }),
      author,
      fonts: (request) => composeFontOrigins(origins, request),
    });
    this.editor = editor;
    const off = [editor.on('change', events.changed), editor.on('selectionChange', events.moved)];
    this.place.className = 'docx-editor';
    editor.attach(this.place);
    this.#free = () => {
      off.forEach((stop) => stop());
      editor.destroy();
    };
  }

  /** The width of its page in pixels, so the place around it can hold it in the middle. */
  get width(): number {
    return ((this.editor.snapshot().pageSetup?.pageWidthTwips ?? 12_240) / 1440) * 96;
  }

  /** A long document opens in steps. */
  async ready(): Promise<void> {
    const end = Date.now() + 20_000;
    while (Date.now() < end) {
      const { isLoading, isOpening, parseError } = this.editor.snapshot();
      if (parseError) throw new Error('This document could not be read.');
      if (!isLoading && !isOpening && this.lines().length) return;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    throw new Error('This document could not be read.');
  }

  /** The paragraphs of the document itself, without headers, footers and notes. */
  lines(): Line[] {
    return this.editor
      .getParagraphs()
      .filter(({ blockId }) => !/^\/word\/(?:header|footer|footnotes|endnotes)/.test(blockId))
      .map(({ blockId, acceptedText }) => ({ id: blockId, text: acceptedText }));
  }
  /** The words of the document, with headings marked, for search, previews and agents. */
  text(): string {
    const levels = new Map(this.editor.getOutline().map(({ blockId, level }) => [blockId, level]));
    return this.lines()
      .map(({ id, text }) => {
        const level = levels.get(id);
        return level === undefined ? text : '#'.repeat(Math.min(6, level + 1)) + ' ' + text;
      })
      .join('\n\n');
  }
  /**
   * Selects the paragraph that starts a part and brings it into view. The kept text of a document
   * may be Markdown, so signs of it do not count.
   */
  reveal(first: string, nth = 0): boolean {
    const plain = (text: string) => fold(text).replace(/[*_`#|>[\]()\s-]/g, '');
    const wanted = plain(first);
    if (!wanted) return false;
    const lines = this.lines();
    const found =
      lines.filter(({ text }) => plain(text) === wanted)[nth] ??
      lines.find(({ text }) => plain(text).includes(wanted));
    if (!found) return false;
    this.#select(
      { blockId: found.id, offset: 0 },
      { blockId: found.id, offset: found.text.length },
    );
    this.editor.focus();
    // The editor scrolls only a container it knows by this class.
    const pages = this.place.parentElement;
    pages?.classList.add('docx-editor__scroll-container');
    this.editor.scrollToBlock(found.id, { block: 'center' });
    pages?.classList.remove('docx-editor__scroll-container');
    return true;
  }
  use(tool: Tool): void {
    const command =
      tool === 'table.insert'
        ? ({ type: 'insertTable', rows: 3, cols: 3 } as Command)
        : commandForSlot(tool);
    if (command) this.editor.exec(command);
    this.editor.focus();
  }
  setStyle(styleId: string): void {
    this.editor.exec({ type: 'setParagraphStyle', styleId } as Command);
    this.editor.focus();
  }
  /** What the bar shows: the style at the caret and the tools that are on. */
  state(): { style: string; on: Tool[]; undo: boolean; redo: boolean } {
    const { formatting, canUndo, canRedo } = this.editor.snapshot();
    const on = toggles.filter((tool) => {
      const command = commandForSlot(tool);
      return !!command && this.editor.isActive(command);
    });
    return { style: formatting?.styleId ?? 'Normal', on, undo: !!canUndo, redo: !!canRedo };
  }
  /** Marks what an agent changed. The marks are only on the screen, never in the file. */
  mark(ids: ReadonlySet<string>): void {
    const ranges = this.lines()
      .filter(({ id, text }) => ids.has(id) && text)
      .map(({ id, text }) => ({ blockId: id, start: 0, length: text.length }));
    if (ranges.length) this.editor.setHighlights('agent', ranges, { className: 'agent-change' });
    else this.editor.clearHighlights('agent');
  }
  async save(): Promise<Uint8Array> {
    return new Uint8Array(await this.editor.save());
  }
  close(): void {
    this.#free();
  }

  /**
   * Makes the changes of one reply. They are one step to undo, and the caret of the person stays.
   * `shown` is the document as the agent read it.
   */
  session(shown: readonly Line[]) {
    const group = this.editor.beginHistoryGroup();
    return {
      apply: (edit: DocumentEdit): Applied => this.#apply(edit, shown, group),
      end: () => group.end(),
    };
  }

  #run(command: Command, group: ReturnType<Editor['beginHistoryGroup']>): boolean {
    return this.editor.exec(command, { historyGroup: group }).ok;
  }
  #select(anchor: Point, head: Point): boolean {
    return this.editor.exec({
      type: 'setSelection',
      range: { anchor, head, scope: { kind: 'body' } },
    } as Command).ok;
  }

  #apply(
    edit: DocumentEdit,
    shown: readonly Line[],
    group: ReturnType<Editor['beginHistoryGroup']>,
  ): Applied {
    const now = this.lines();
    const place = new Map(now.map((line, index) => [line.id, index]));
    const wanted = shown.slice(Math.max(0, edit.from - 1), edit.to);
    if (edit.from > shown.length || edit.to > shown.length) return 'changed-meanwhile';
    // Somebody wrote there since, so their words win.
    for (const line of edit.kind === 'insert' ? [] : wanted)
      if (now[place.get(line.id) ?? -1]?.text !== line.text) return 'changed-meanwhile';
    const first = place.get(wanted[0]?.id ?? '');
    const last = place.get(wanted.at(-1)?.id ?? '');
    if (edit.from > 0 && (first === undefined || last === undefined)) return 'changed-meanwhile';

    const line =
      edit.kind === 'replace' && edit.from === edit.to ? plainLine(edit.content) : undefined;
    if (line !== undefined && first !== undefined) {
      const { id, text } = now[first]!;
      const change = smallestChange(text, line);
      if (!change) return 'done';
      const match = {
        blockId: id,
        start: change.start,
        length: change.length,
        expectedText: text.slice(change.start, change.start + change.length),
      };
      if (this.#run({ type: 'replaceMatch', match, text: change.text } as Command, group))
        return 'done';
    }
    const caret = this.editor.getSelectionRange();
    try {
      return this.#rewrite(edit, now, first, last, group) ? 'done' : 'changed-meanwhile';
    } finally {
      if (caret) this.#select(caret.anchor, caret.head);
    }
  }

  #rewrite(
    edit: DocumentEdit,
    now: readonly Line[],
    first: number | undefined,
    last: number | undefined,
    group: ReturnType<Editor['beginHistoryGroup']>,
  ): boolean {
    const at = (index: number, end: boolean): Point => ({
      blockId: now[index]!.id,
      offset: end ? now[index]!.text.length : 0,
    });
    const tokens = markdown.lexer(edit.content);
    const html = markdown.parser(tokens);
    const wanted = styles(tokens);
    const before = first === undefined ? 0 : edit.kind === 'insert' ? first + 1 : first;
    let listed: Command | undefined;
    if (edit.kind === 'delete') return this.#remove(now, first!, last!, group);
    if (edit.kind === 'insert') {
      const point = at(first ?? 0, first !== undefined);
      const empty = now.length === 1 && !now[0]!.text;
      if (!this.#select(point, point)) return false;
      listed = this.#inList();
      if (!empty) {
        if (!this.#run({ type: 'splitParagraph' } as Command, group)) return false;
        const made = { blockId: this.lines()[before]!.id, offset: 0 };
        if (!this.#select(made, made)) return false;
      }
    } else if (!this.#select(at(first!, false), at(last!, true))) return false;
    if (!this.#run({ type: 'paste', text: edit.content, html } as Command, group)) return false;
    const after = this.lines();
    // Paragraphs of one style in a row are set together, which matters in a long document.
    for (let start = 0; start < wanted.length; ) {
      const styleId = wanted[start];
      let end = start;
      while (!listed && wanted[end + 1] === styleId && end + 1 < wanted.length) end++;
      const [from, to] = [after[before + start], after[before + end]];
      start = end + 1;
      // A changed paragraph keeps its own style, so an item of a list stays one.
      if (!styleId || !from || !to || (edit.kind === 'replace' && styleId === 'Normal')) continue;
      const tail = { blockId: to.id, offset: to.text.length };
      if (!this.#select({ blockId: from.id, offset: 0 }, tail)) continue;
      this.#run({ type: 'setParagraphStyle', styleId } as Command, group);
      // Text put in after an item of a list is not the next item. The editor cannot group this.
      if (listed && this.editor.isActive(listed)) this.editor.exec(listed);
    }
    return true;
  }
  /** What takes the paragraph with the caret out of its list, if it is in one. */
  #inList(): Command | undefined {
    for (const tool of ['list.bullet', 'list.numbered'] as const) {
      const list = commandForSlot(tool);
      if (list && this.editor.isActive(list)) return list;
    }
    return undefined;
  }
  #remove(
    now: readonly Line[],
    first: number,
    last: number,
    group: ReturnType<Editor['beginHistoryGroup']>,
  ): boolean {
    const start = { blockId: now[first]!.id, offset: 0 };
    const end = { blockId: now[last]!.id, offset: now[last]!.text.length };
    const free = (index: number) => {
      const line = now[index];
      if (!line) return false;
      const point = { blockId: line.id, offset: 0 };
      return this.#select(point, point) && !this.editor.getSelectedTable();
    };
    const before = now[first - 1];
    const whole = free(first) && free(last);
    // Deleting cannot join a step with other changes, and putting one letter back in place can.
    const letter = [...(before?.text ?? '')].at(-1);
    if (whole && before && letter && free(first - 1)) {
      const from = { blockId: before.id, offset: before.text.length - letter.length };
      if (
        this.#select(from, end) &&
        this.#run({ type: 'pasteWithoutFormatting', text: letter } as Command, group)
      )
        return true;
    }
    // A cell of a table is only emptied.
    const next = whole && free(last + 1) ? { blockId: now[last + 1]!.id, offset: 0 } : end;
    return this.#select(start, next) && this.editor.exec({ type: 'deleteText' } as Command).ok;
  }
}
