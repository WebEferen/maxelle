// Loaded only when a Markdown file or a web page is opened. See kinds.ts.
import type { DocumentEdit } from '@maxelle/core';
import { button, icon, select, toggle } from '@maxelle/design-system';
import { LineBuffer, type Applied, type Line } from './line-buffer.js';
import { blocks, continuation, toggleTask, type Block } from './markdown-blocks.js';
import { escapeText as e } from './view-helpers.js';
import { WebPreview, widths, type Width } from './web-preview.js';
import { webText } from './web-frame.js';

type View = 'formatted' | 'source' | 'split' | 'preview';
export type TextTool = 'history.undo' | 'history.redo';
type Format = 'bold' | 'italic' | 'code' | 'link' | 'bullets' | 'numbers' | 'tasks' | 'table';

const previewDelay = 300;
const splitFrom = 620;
const viewNames: Readonly<Record<View, string>> = {
  formatted: 'Formatted',
  source: 'Source',
  split: 'Split',
  preview: 'Preview',
};
const blockStyles = [
  ['', 'Text'],
  ['# ', 'Heading 1'],
  ['## ', 'Heading 2'],
  ['### ', 'Heading 3'],
  ['> ', 'Quote'],
] as const;

const choice = (group: 'view' | 'width', value: string, label: string) =>
  `<button type="button" class="tx-choice" data-${group}="${value}" aria-pressed="false">${label}</button>`;
const tool = (data: string, label: string, content: string) =>
  `<button type="button" class="web-tool" ${data} aria-label="${label}" title="${label}">${content}</button>`;
const format = (name: Format, label: string, content: string) =>
  tool(`data-format="${name}"`, label, content);
const history =
  tool('data-history="history.undo"', 'Undo', icon('undo')) +
  tool('data-history="history.redo"', 'Redo', icon('redo'));

const markdownBar = () =>
  `${history}<i></i>${select({
    options: blockStyles.map(([value, label]) => ({ value, label })),
    value: '',
    attrs: { 'aria-label': 'Paragraph style', class: 'tx-style' },
  })}<i></i>${format('bold', 'Bold', '<b>B</b>')}${format('italic', 'Italic', '<em>I</em>')}${format('code', 'Code', icon('code'))}${format('link', 'Link', icon('open'))}<i></i>${format('bullets', 'Bulleted list', icon('bullets'))}${format('numbers', 'Numbered list', icon('numbers'))}${format('tasks', 'Task list', icon('check'))}${format('table', 'Insert a table', icon('table'))}<span class="tx-views" role="group" aria-label="View">${choice('view', 'formatted', 'Formatted')}${choice('view', 'source', 'Source')}</span><button type="button" class="doc-print" data-document="print" aria-pressed="false" title="Show the page as it prints">Print view</button>`;

const webBar = () =>
  `${history}<span class="tx-views" role="group" aria-label="View">${(['source', 'split', 'preview'] as const).map((view) => choice('view', view, viewNames[view])).join('')}</span><span class="tx-views tx-widths" role="group" aria-label="Width of the preview">${Object.keys(
    widths,
  )
    .map((width) => choice('width', width, width[0]!.toUpperCase() + width.slice(1)))
    .join(
      '',
    )}</span>${WebPreview.canRunScripts ? toggle({ label: 'Run scripts', attrs: { class: 'tx-scripts' } }) : ''}`;

export class TextWriter {
  readonly kind = 'text';
  readonly place = document.createElement('div');
  readonly #web: boolean;
  readonly #buffer: LineBuffer;
  readonly #events: { changed(): void; moved(): void };
  readonly #encode: (text: string) => Uint8Array;
  readonly #bar: HTMLElement;
  readonly #body: HTMLElement;
  readonly #source: HTMLElement;
  readonly #area: HTMLTextAreaElement;
  readonly #marks: HTMLElement;
  readonly #page: HTMLElement;
  readonly #preview: WebPreview | undefined;
  readonly #note: HTMLElement;
  #view: View;
  #blocks: Block[] = [];
  /** The block being written, by where it starts and ends in the source. */
  #editing: { start: number; end: number; field: HTMLTextAreaElement } | undefined;
  /** The field the tools of the bar write into. */
  #field: HTMLTextAreaElement | undefined;
  #current = 0;
  #marked: ReadonlySet<string> = new Set();
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(data: Uint8Array, web: boolean, events: { changed(): void; moved(): void }) {
    this.#web = web;
    this.#events = events;
    const decoded = new TextDecoder().decode(data);
    const newline = decoded.includes('\r\n') ? '\r\n' : '\n';
    this.#encode = (text) => new TextEncoder().encode(text.replace(/\n/g, newline));
    this.#buffer = new LineBuffer(decoded.replace(/\r\n?/g, '\n'), !web);
    this.#view = web ? (innerWidth >= splitFrom ? 'split' : 'preview') : 'formatted';

    this.place.className = 'text-doc' + (web ? ' is-web' : '');
    this.place.innerHTML = `<div class="tx-bar" role="toolbar" aria-label="${web ? 'Page' : 'Formatting'}">${web ? webBar() : markdownBar()}</div><p class="tx-note" role="status" hidden></p><div class="tx-body"><div class="tx-source" tabindex="-1"><div class="tx-marks" aria-hidden="true"></div><textarea class="tx-area" aria-label="${web ? 'HTML of the page' : 'Markdown'}" spellcheck="${!web}" autocapitalize="off" autocomplete="off"></textarea></div><div class="tx-page"></div></div>`;
    const find = <T extends HTMLElement>(selector: string) =>
      this.place.querySelector<T>(selector)!;
    this.#bar = find('.tx-bar');
    this.#note = find('.tx-note');
    this.#body = find('.tx-body');
    this.#source = find('.tx-source');
    this.#area = find('.tx-area');
    this.#marks = find('.tx-marks');
    this.#page = find('.tx-page');
    if (web) {
      this.#preview = new WebPreview(() => {
        this.#note.textContent = 'Scripts cannot run on this computer.';
        this.#note.hidden = false;
        this.#scripts(false);
      });
      this.#preview.width = 'desktop';
      this.#page.replaceWith(this.#preview.place);
    }
    this.#listen();
    this.#draw();
  }

  async ready(): Promise<void> {}
  lines(): Line[] {
    return this.#buffer.lines();
  }
  text(): string {
    return this.#buffer.source;
  }
  async save(): Promise<Uint8Array> {
    this.#buffer.pause();
    return this.#encode(this.#buffer.source);
  }
  close(): void {
    clearTimeout(this.#timer);
    this.#preview?.destroy();
  }
  state(): { undo: boolean; redo: boolean } {
    return { undo: this.#buffer.canUndo, redo: this.#buffer.canRedo };
  }
  use(tool: TextTool): void {
    const done = tool === 'history.undo' ? this.#buffer.undo() : this.#buffer.redo();
    if (done) this.#rewritten();
  }
  mark(ids: ReadonlySet<string>): void {
    if (!ids.size && !this.#marked.size) return;
    this.#marked = ids;
    // The marks are in the source, so it comes into sight.
    if (ids.size && this.#view === 'preview')
      this.#view = innerWidth >= splitFrom ? 'split' : 'source';
    this.#draw();
  }
  session(shown: readonly Line[]) {
    const session = this.#buffer.session(shown);
    return {
      apply: (edit: DocumentEdit): Applied => {
        // What an agent wrote has not been looked at, so it does not run by itself.
        this.#scripts(false);
        const applied = session.apply(edit);
        if (applied === 'done') this.#rewritten();
        return applied;
      },
      end: () => session.end(),
    };
  }
  /** Brings the part that starts with these words into view. */
  reveal(first: string, nth = 0): void {
    const plain = (text: string) => text.toLowerCase().replace(/[*_`#|>[\]()\s-]/g, '');
    const wanted = plain(first);
    if (!wanted) return;
    const lines = this.#buffer.source.split('\n');
    const same = lines.flatMap((line, at) => (plain(line) === wanted ? [at] : []));
    const at = same[nth] ?? lines.findIndex((line) => plain(line).includes(wanted));
    if (at < 0) return;
    const offset = lines.slice(0, at).join('\n').length + (at ? 1 : 0);
    if (this.#view === 'formatted') {
      const block = this.#blocks.findIndex(({ end }) => end > offset);
      this.#page.querySelectorAll('.tx-block')[block]?.scrollIntoView({ block: 'center' });
    } else {
      this.#area.focus({ preventScroll: true });
      this.#area.setSelectionRange(offset, offset + lines[at]!.length);
      this.#marks.children[at]?.scrollIntoView({ block: 'center' });
    }
  }

  #listen(): void {
    this.#area.addEventListener('input', () => this.#typed(this.#area.value));
    this.#area.addEventListener('focus', () => (this.#field = this.#area));
    this.#area.addEventListener('keydown', (event) => this.#keys(event, this.#area));
    // A click on a tool keeps the words chosen.
    this.#bar.addEventListener('mousedown', (event) => {
      if (event.target instanceof Element && event.target.closest('button')) event.preventDefault();
    });
    this.#bar.addEventListener('click', (event) => {
      const found = event.target instanceof Element ? event.target.closest('button') : null;
      const { view, width, format: wanted, history: step } = found?.dataset ?? {};
      if (view) this.#show(view as View);
      if (width) this.#resize(width as Width);
      if (wanted) this.#format(wanted as Format);
      if (step) this.use(step as TextTool);
    });
    this.#bar.addEventListener('change', (event) => {
      const target = event.target;
      if (target instanceof HTMLInputElement && target.classList.contains('tx-scripts')) {
        this.#note.hidden = !target.checked;
        this.#note.textContent =
          'Scripts run inside the preview, cut off from the app and the internet.';
        if (this.#preview) this.#preview.scripts = target.checked;
      }
      if (target instanceof HTMLSelectElement) this.#style(target.value);
    });
    this.#page.addEventListener('click', (event) => this.#pageClick(event));
    this.#page.addEventListener('keydown', (event) => this.#pageKeys(event));
  }

  #scripts(on: boolean): void {
    const box = this.#bar.querySelector<HTMLInputElement>('.tx-scripts');
    if (box) box.checked = on;
    if (!on && this.#preview?.scripts) {
      this.#preview.scripts = false;
      this.#note.hidden = true;
    }
  }

  #typed(source: string): void {
    if (!this.#buffer.write(source)) return;
    this.#marked = new Set();
    this.#drawSource();
    this.#later();
    this.#events.changed();
  }
  /** Somebody else than the field in use changed the text. */
  #rewritten(): void {
    const editing = this.#editing;
    const caret = editing?.field.selectionStart ?? 0;
    const words = editing?.field.value;
    const focused = !!editing && document.activeElement === editing.field;
    this.#editing = undefined;
    this.#draw();
    if (editing && focused) {
      const at = this.#blocks.findIndex(
        ({ start, end }) => this.#buffer.source.slice(start, end) === words,
      );
      if (at >= 0) this.#edit(at, caret);
    }
    this.#events.changed();
    this.#events.moved();
  }

  #show(view: View): void {
    this.#view = view;
    this.#buffer.pause();
    this.#editing = undefined;
    this.#field = undefined;
    this.#draw();
  }
  #resize(width: Width): void {
    if (!this.#preview) return;
    this.#preview.width = width;
    this.#pressed('width', width);
    if (this.#view === 'source') this.#show('preview');
  }
  #pressed(group: 'view' | 'width', value: string): void {
    for (const found of this.#bar.querySelectorAll<HTMLElement>(`[data-${group}]`))
      found.ariaPressed = String(found.dataset[group] === value);
  }

  #draw(): void {
    const view = this.#view;
    this.#body.dataset.view = view;
    this.#pressed('view', view);
    if (this.#web && !this.#bar.querySelector('[data-width][aria-pressed="true"]'))
      this.#pressed('width', 'desktop');
    this.#source.hidden = view !== 'source' && view !== 'split';
    this.#drawSource();
    if (this.#preview) {
      this.#preview.place.hidden = view === 'source';
      if (view !== 'source') this.#preview.show(this.#buffer.source);
    } else {
      this.#page.hidden = view !== 'formatted';
      if (view === 'formatted') this.#drawPage();
    }
  }
  #drawSource(): void {
    const source = this.#buffer.source;
    if (this.#area.value !== source) this.#area.value = source;
    // The same words behind the field, which give it its height and carry the marks.
    this.#marks.innerHTML = this.#buffer
      .lines()
      .map(
        ({ id, text }) =>
          `<div${this.#marked.has(id) ? ' class="agent-change"' : ''}>${e(text) || '&#8203;'}</div>`,
      )
      .join('');
  }
  #later(): void {
    if (!this.#preview || this.#view === 'source') return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#preview?.show(this.#buffer.source), previewDelay);
  }

  /** Where each line that an agent changed starts and ends in the source. */
  #changed(): [number, number][] {
    let at = 0;
    return this.#buffer.lines().flatMap(({ id, text }): [number, number][] => {
      const start = at;
      at += text.length + 1;
      return this.#marked.has(id) && text ? [[start, start + text.length]] : [];
    });
  }
  #drawPage(): void {
    const source = this.#buffer.source;
    this.#blocks = source.trim() ? blocks(source) : [];
    this.#current = Math.min(this.#current, Math.max(0, this.#blocks.length - 1));
    const changed = this.#changed();
    this.#page.innerHTML =
      this.#blocks
        .map(({ start, end, type, html }, index) => {
          const marked = changed.some(([from, to]) => from < end && to > start);
          return `<div class="tx-block${marked ? ' agent-change' : ''}" data-block="${index}" data-type="${type}" tabindex="${index === this.#current ? 0 : -1}" role="group" aria-label="Block ${index + 1} of ${this.#blocks.length}. Press Enter to edit.">${html}</div>`;
        })
        .join('') +
      button({
        label: this.#blocks.length ? 'Add text' : 'Start writing',
        variant: 'ghost',
        className: 'tx-add',
      });
    for (const link of this.#page.querySelectorAll('a')) link.tabIndex = -1;
  }

  #pageClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof Element) || target.closest('textarea')) return;
    if (target.closest('.tx-add')) return this.#add();
    const block = target.closest<HTMLElement>('.tx-block');
    // The empty paper under the words is a place to write as well.
    if (target === this.#page) {
      // The page may still wait to be drawn after what was just written.
      if (!this.#editing) this.#drawPage();
      const last = this.#blocks.length - 1;
      if (last < 0) return this.#add();
      const words = this.#page.querySelector(`[data-block="${last}"]`);
      if (words && event.clientY > words.getBoundingClientRect().bottom)
        this.#edit(last, this.#blocks[last]!.end - this.#blocks[last]!.start);
      return;
    }
    if (!block) return;
    const index = Number(block.dataset.block);
    if (target instanceof HTMLInputElement && target.classList.contains('tx-task')) {
      const nth = [...block.querySelectorAll('.tx-task')].indexOf(target);
      this.#tick(index, nth);
      return;
    }
    // A link opens, and words being chosen stay chosen.
    if (target.closest('a') || !getSelection()?.isCollapsed) return;
    this.#edit(index);
  }
  #tick(index: number, nth: number): void {
    const found = this.#blocks[index];
    if (!found) return;
    const source = this.#buffer.source;
    this.#buffer.pause();
    const next = toggleTask(source.slice(found.start, found.end), nth);
    if (!this.#buffer.write(source.slice(0, found.start) + next + source.slice(found.end))) return;
    this.#buffer.pause();
    this.#rewritten();
    this.#page.querySelectorAll<HTMLInputElement>(`[data-block="${index}"] .tx-task`)[nth]?.focus();
  }
  #pageKeys(event: KeyboardEvent): void {
    const block = event.target;
    if (!(block instanceof HTMLElement) || !block.classList.contains('tx-block')) return;
    const index = Number(block.dataset.block);
    const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (step) {
      event.preventDefault();
      this.#focusBlock(index + step);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      this.#edit(index);
    } else if (event.key === ' ' && block.querySelector('.tx-task')) {
      event.preventDefault();
      this.#tick(index, 0);
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      this.use(event.shiftKey ? 'history.redo' : 'history.undo');
      this.#focusBlock(index);
    }
  }
  #focusBlock(index: number): void {
    const all = this.#page.querySelectorAll<HTMLElement>('.tx-block');
    const at = Math.max(0, Math.min(all.length - 1, index));
    for (const block of all) block.tabIndex = -1;
    const found = all[at];
    if (!found) return this.#page.querySelector<HTMLElement>('.tx-add')?.focus();
    this.#current = at;
    found.tabIndex = 0;
    found.focus();
  }

  #add(): void {
    const source = this.#buffer.source.replace(/\n+$/, '');
    const start = source ? source.length + 2 : 0;
    this.#buffer.pause();
    this.#buffer.write(source ? source + '\n\n' : '');
    this.#page.querySelector('.tx-add')?.insertAdjacentHTML('beforebegin', '<div></div>');
    const host = this.#page.querySelector<HTMLElement>('.tx-add')!.previousElementSibling!;
    this.#open(host as HTMLElement, start, start, 'paragraph');
  }
  #edit(index: number, caret?: number): void {
    const found = this.#blocks[index];
    const host = this.#page.querySelector<HTMLElement>(`[data-block="${index}"]`);
    if (!found || !host) return;
    this.#current = index;
    this.#buffer.pause();
    this.#open(host, found.start, found.end, found.type, caret);
  }
  #open(host: HTMLElement, start: number, end: number, type: string, caret?: number): void {
    const field = document.createElement('textarea');
    field.className = 'tx-field';
    field.setAttribute('aria-label', 'Markdown of this block. Press Escape when done.');
    field.value = this.#buffer.source.slice(start, end);
    field.rows = 1;
    const editing = { start, end, field };
    this.#editing = editing;
    this.#field = field;
    host.className = 'tx-block is-editing';
    host.dataset.type = type;
    host.removeAttribute('tabindex');
    host.removeAttribute('role');
    host.removeAttribute('aria-label');
    host.replaceChildren(field);
    const fit = () => {
      field.style.height = '0';
      field.style.height = field.scrollHeight + 'px';
    };
    field.addEventListener('input', () => {
      const source = this.#buffer.source;
      const next = source.slice(0, editing.start) + field.value + source.slice(editing.end);
      editing.end = editing.start + field.value.length;
      this.#typed(next);
      fit();
    });
    field.addEventListener('keydown', (event) => this.#keys(event, field));
    field.addEventListener('focus', () => (this.#field = field));
    field.addEventListener('blur', (event) => {
      // The tools of the bar still write into it.
      const to = event.relatedTarget;
      if (to instanceof Element && (this.#bar.contains(to) || to.closest('.doc-menus'))) return;
      if (this.#editing === editing) this.#leave();
    });
    field.focus({ preventScroll: true });
    fit();
    const at = caret ?? field.value.length;
    field.setSelectionRange(at, at);
    this.#events.moved();
  }
  #leave(): void {
    this.#editing = undefined;
    this.#field = undefined;
    this.#buffer.pause();
    // A click elsewhere on the page must still find what it was aimed at.
    requestAnimationFrame(() => {
      if (!this.#editing && this.#view === 'formatted') this.#drawPage();
    });
  }
  #move(step: -1 | 1): void {
    const editing = this.#editing;
    if (!editing) return;
    this.#editing = undefined;
    this.#drawPage();
    const next =
      step < 0
        ? this.#blocks.findLastIndex(({ start }) => start < editing.start)
        : this.#blocks.findIndex(({ start }) => start > editing.end);
    if (next >= 0) this.#edit(next, step < 0 ? undefined : 0);
    else this.#focusBlock(step < 0 ? 0 : this.#blocks.length - 1);
  }

  #keys(event: KeyboardEvent, field: HTMLTextAreaElement): void {
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    const { selectionStart: from, selectionEnd: to, value } = field;
    if (mod && key === 'z') {
      event.preventDefault();
      return this.use(event.shiftKey ? 'history.redo' : 'history.undo');
    }
    if (mod && !this.#web && (key === 'b' || key === 'i' || key === 'k')) {
      event.preventDefault();
      return this.#format(key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'link');
    }
    if (event.key === 'Enter' && !mod && !event.shiftKey && !event.isComposing && !this.#web) {
      const start = value.lastIndexOf('\n', from - 1) + 1;
      const next = from === to ? continuation(value.slice(start, from)) : undefined;
      if (!next) return;
      event.preventDefault();
      if (next.empty) this.#insert(field, start, from, '');
      else this.#insert(field, from, to, '\n' + next.prefix);
    }
    if (field === this.#area) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      const { start } = this.#editing!;
      this.#editing = undefined;
      this.#drawPage();
      this.#focusBlock(this.#blocks.findIndex((block) => block.start >= start));
    } else if (event.key === 'ArrowUp' && !to) {
      event.preventDefault();
      this.#move(-1);
    } else if (event.key === 'ArrowDown' && from === value.length) {
      event.preventDefault();
      this.#move(1);
    }
  }

  /** Through the field, so it is one step of the same history as typing. */
  #insert(field: HTMLTextAreaElement, from: number, to: number, words: string): void {
    field.setRangeText(words, from, to, 'end');
    field.dispatchEvent(new Event('input'));
  }
  #format(wanted: Format): void {
    const field = this.#field;
    if (!field?.isConnected) return;
    this.#buffer.pause();
    field.focus({ preventScroll: true });
    const { selectionStart: from, selectionEnd: to, value } = field;
    const chosen = value.slice(from, to);
    const wrap = (open: string, close: string, placeholder: string) => {
      const words = chosen || placeholder;
      this.#insert(field, from, to, open + words + close);
      field.setSelectionRange(from + open.length, from + open.length + words.length);
    };
    if (wanted === 'bold') return wrap('**', '**', 'bold');
    if (wanted === 'italic') return wrap('*', '*', 'italic');
    if (wanted === 'code')
      return chosen.includes('\n') ? wrap('```\n', '\n```', 'code') : wrap('`', '`', 'code');
    if (wanted === 'link') return wrap('[', '](https://)', 'link');
    if (wanted === 'table') {
      const gap = from && value[from - 1] !== '\n' ? '\n\n' : '';
      return this.#insert(
        field,
        from,
        to,
        `${gap}| Name | Value |\n| --- | --- |\n|  |  |\n|  |  |`,
      );
    }
    this.#prefix(field, (_, index) =>
      wanted === 'bullets' ? '- ' : wanted === 'numbers' ? `${index + 1}. ` : '- [ ] ',
    );
  }
  #style(mark: string): void {
    const field = this.#field;
    if (!field?.isConnected) return;
    this.#buffer.pause();
    field.focus({ preventScroll: true });
    this.#prefix(field, () => mark);
  }
  /** Puts a mark before each chosen line, in place of the one it had. */
  #prefix(field: HTMLTextAreaElement, mark: (line: string, index: number) => string): void {
    const { selectionStart: from, selectionEnd: to, value } = field;
    const start = value.lastIndexOf('\n', from - 1) + 1;
    const found = value.indexOf('\n', to);
    const end = found < 0 ? value.length : found;
    const next = value
      .slice(start, end)
      .split('\n')
      .map(
        (line, index) =>
          mark(line, index) +
          line.replace(/^\s*(?:#{1,6}\s+|>\s?|(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)/, ''),
      )
      .join('\n');
    this.#insert(field, start, end, next);
  }

  /** The words of it, for search and agents. */
  words(): string {
    return this.#web ? webText(this.text()) : this.text();
  }
}
