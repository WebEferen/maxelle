import { newestVersion, parseScene, type WorkDocument } from '@maxelle/core';
import type { Desk, OpenDocument } from './desk.js';
import { exportChoices } from './document-export.js';
import { kindOf, type Kind, type KindId } from './kinds.js';
import { chatWidth, splitFrom } from './split.js';
import type { Tool } from './writer.js';
import { documentPane, paneMenus, paragraphStyles, saveText } from './views/documents.js';

const printPreference = 'maxelle.documents.print';
/** Documents look like the app until the person asks to see them as they print. */
export function readPrintView(): boolean {
  try {
    return localStorage.getItem(printPreference) === 'true';
  } catch {
    return false;
  }
}

/** Tools that move into the menu of the header where the pane is narrow. */
const extraTools: Partial<Record<KindId, readonly (readonly [string, string])[]>> = {
  document: [
    ['[data-tool="list.bullet"]', 'Bulleted list'],
    ['[data-tool="list.numbered"]', 'Numbered list'],
    ['[data-tool="table.insert"]', 'Insert a table'],
  ],
  text: [
    ['[data-format="code"]', 'Code'],
    ['[data-format="link"]', 'Link'],
    ['[data-format="numbers"]', 'Numbered list'],
    ['[data-format="tasks"]', 'Task list'],
    ['[data-format="table"]', 'Insert a table'],
  ],
};

interface PaneContext {
  desk: Desk;
  find(id: string): WorkDocument | undefined;
  rename(id: string, title: string): Promise<void>;
  versions(id: string): void;
  access(id: string): void;
  /** Says who may read it, or nothing when only its conversation does. */
  readers(id: string): string;
  outside(id: string): Promise<void>;
  hide(id: string): Promise<void>;
  /** The table of a hidden copy, when this computer can open it. */
  table(id: string): Promise<{ table: unknown; durable: boolean }>;
  /** The text of a hidden copy with the real values, to show and not to keep. */
  real(id: string): Promise<string>;
  saveReal(id: string): Promise<void>;
  /** The conversation of the document is on the screen. */
  beside(roomId: string): boolean;
  failed(error: unknown): void;
}

/** The editor. It lives beside the page, because the page is drawn again all the time. */
export class DocumentPane {
  readonly #context: PaneContext;
  readonly #root = document.createElement('section');
  #copy: OpenDocument | undefined;
  /** The one it shows or is about to show. */
  #id = '';
  /** How often the copy had changed when its real data was shown. */
  #shownReal: number | undefined;
  /** What an agent did last, until the person keeps it, takes it back or writes on. */
  #last: { before: string; changes: number } | undefined;

  constructor(context: PaneContext) {
    this.#context = context;
    const root = this.#root;
    root.id = 'document-pane';
    root.hidden = true;
    root.setAttribute('aria-label', 'Document');
    root.innerHTML = documentPane();
    window.document.body.append(root);
    root.addEventListener('click', (event) => {
      const button = event.target instanceof Element ? event.target.closest('button') : null;
      const writer = this.#copy?.writer;
      if (button?.dataset.tool && writer?.kind === 'document')
        writer.use(button.dataset.tool as Tool);
      if (button?.dataset.document) this.act(button.dataset.document).catch(this.#context.failed);
    });
    // The words chosen in the document must stay chosen when a tool is clicked.
    root.querySelector('.doc-tools')?.addEventListener('mousedown', (event) => {
      if (!(event.target instanceof HTMLSelectElement)) event.preventDefault();
    });
    // Opening the menu must not end the writing its tools are for.
    this.#find('.doc-menus').addEventListener('mousedown', (event) => event.preventDefault());
    this.#find('.doc-style').addEventListener('change', (event) => {
      const writer = this.#copy?.writer;
      if (writer?.kind === 'document') writer.setStyle((event.target as HTMLSelectElement).value);
    });
    this.#find('.doc-real-switch').addEventListener('change', (event) => {
      this.#real((event.target as HTMLInputElement).checked).catch(this.#context.failed);
    });
    const title = this.#find<HTMLInputElement>('.doc-title');
    title.addEventListener('change', () => {
      if (this.#id) void this.#context.rename(this.#id, title.value).catch(this.#context.failed);
    });
    title.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') title.blur();
    });
    addEventListener('resize', () => this.rendered());
    this.#print(readPrintView());
  }

  get id(): string {
    return this.#id;
  }
  #find<T extends HTMLElement>(selector: string): T {
    const found = this.#root.querySelector<T>(selector);
    if (!found) throw new Error('The document pane is incomplete.');
    return found;
  }

  async open(id: string): Promise<void> {
    if (this.#id === id) return this.rendered();
    const known = this.#context.find(id);
    const kind = known && kindOf(newestVersion(known).file.name);
    const styles = kind?.styles ?? './writer.css';
    if (!window.document.querySelector(`link[href="${styles}"]`)) {
      const link = window.document.createElement('link');
      link.rel = 'stylesheet';
      link.href = styles;
      window.document.head.append(link);
    }
    const leaving = this.close();
    this.#id = id;
    this.#root.hidden = false;
    this.#root.toggleAttribute('data-loading', true);
    this.rendered();
    try {
      await leaving;
      const copy = await this.#context.desk.take(id);
      if (this.#id !== id) return await this.#context.desk.release(copy);
      this.#copy = copy;
      const sheet = copy.writer.kind === 'sheet';
      this.#root.toggleAttribute('data-sheet', sheet);
      this.#root.dataset.kind = kind?.id ?? '';
      this.#find('[data-document="outside"]').textContent = kind?.outside ?? 'Show in folder';
      this.#find('[data-document="hide"]').hidden = !kind?.hides;
      this.#menus(known!, kind);
      if (copy.writer.kind === 'document')
        copy.writer.place.style.maxWidth = copy.writer.width + 'px';
      this.#find('.doc-pages').replaceChildren(copy.writer.place);
      this.#fit();
      this.#print(readPrintView());
      this.#root.removeAttribute('data-loading');
      if (copy.writer.kind === 'sheet') copy.writer.shown();
      this.moved(id);
      await this.#hiddenBar(id);
    } catch (error) {
      if (this.#id === id) await this.close();
      throw error;
    }
  }
  /** Makes the page smaller where the pane is narrower than paper. */
  #fit(): void {
    const writer = this.#copy?.writer;
    if (writer?.kind !== 'document') return;
    const room = this.#find('.doc-pages').clientWidth - 36;
    const scale = Math.min(1, Math.max(0.5, room / writer.width));
    if (writer.editor.getZoom() !== scale) writer.editor.setZoom(scale);
  }
  #menus(document: WorkDocument, kind: Kind | undefined): void {
    const more = [
      { id: 'access', label: 'Access' },
      ...(kind?.hides ? [{ id: 'hide', label: 'Hide personal data' }] : []),
      { id: 'versions', label: 'Versions' },
      { id: 'outside', label: kind?.outside ?? 'Show in folder' },
      ...(kind && ['document', 'text', 'slides', 'canvas'].includes(kind.id)
        ? [{ id: 'print', label: 'Print view' }]
        : []),
      ...(extraTools[kind?.id as KindId] ?? []).map(([selector, label]) => ({
        id: 'tool:' + selector,
        label,
      })),
    ];
    this.#find('.doc-menus').innerHTML = paneMenus(
      kind ? exportChoices(kind.id, newestVersion(document).file.name) : [],
      more,
    );
  }
  /** Brings a part of the open document into view. */
  reveal({ range, first, nth }: { range?: string; first?: string; nth?: number }): void {
    const writer = this.#copy?.writer;
    if (writer?.kind === 'sheet' && range) writer.reveal(range);
    else if ((writer?.kind === 'document' || writer?.kind === 'text') && first)
      writer.reveal(first, nth);
  }
  /** Saves first, and the words stay on the screen until they are kept. */
  async close(): Promise<void> {
    const copy = this.#copy;
    this.#copy = undefined;
    this.#id = '';
    this.#said('');
    this.#plain();
    this.#find('.doc-hidden').hidden = true;
    this.#root.hidden = true;
    this.rendered();
    if (copy) await this.#context.desk.release(copy);
    if (!this.#copy) this.#find('.doc-pages').replaceChildren();
  }
  /** Loads the document once more after an older version came back. */
  async again(): Promise<void> {
    const id = this.#id;
    if (!id) return;
    await this.close();
    await this.open(id);
  }

  async #hiddenBar(id: string): Promise<void> {
    if (!this.#context.find(id)?.anonymised) return;
    const { table, durable } = await this.#context.table(id);
    if (this.#id !== id) return;
    const bar = this.#find('.doc-hidden');
    bar.querySelector('[role="status"]')!.textContent = !table
      ? 'The real data of this copy is not on this computer, so it cannot be shown.'
      : durable
        ? 'Personal data is hidden in this copy.'
        : 'Personal data is hidden. This computer forgets the real values when Maxelle closes.';
    for (const part of bar.querySelectorAll<HTMLElement>('.jx-toggle, button'))
      part.hidden = !table;
    bar.hidden = false;
  }
  /** Shows real values in place of the document. Nothing is written. */
  async #real(on: boolean): Promise<void> {
    const id = this.#id;
    const copy = this.#copy;
    if (!on || !copy) return this.#plain();
    const html = await this.#context.real(id);
    if (this.#id !== id || !this.#find<HTMLInputElement>('.doc-real-switch').checked) return;
    this.#shownReal = copy.changes;
    const view = this.#find('.doc-real');
    view.innerHTML = html;
    view.hidden = false;
    this.#root.toggleAttribute('data-real', true);
  }
  #plain(): void {
    this.#shownReal = undefined;
    this.#find<HTMLInputElement>('.doc-real-switch').checked = false;
    const view = this.#find('.doc-real');
    view.hidden = true;
    view.innerHTML = '';
    this.#root.removeAttribute('data-real');
  }

  /** Only the screen changes. The file always keeps its own colours. */
  #print(on: boolean): void {
    window.document.body.toggleAttribute('data-print-view', on);
    const writer = this.#copy?.writer;
    writer?.place.classList.toggle('dark', !on);
    if (writer?.kind === 'scene') writer.print(on);
    for (const button of this.#root.querySelectorAll('[data-document="print"]'))
      button.ariaPressed = String(on);
  }

  async act(action: string): Promise<void> {
    if (action.startsWith('tool:'))
      return this.#root.querySelector<HTMLElement>(action.slice(5))?.click();
    if (action === 'close') {
      await this.close();
      return window.document.querySelector<HTMLElement>('#chat-compose textarea')?.focus();
    }
    if (action === 'print') {
      const on = !readPrintView();
      try {
        localStorage.setItem(printPreference, String(on));
      } catch {
        /* Still applies until the document closes. */
      }
      return this.#print(on);
    }
    if (action === 'versions') return this.#context.versions(this.#id);
    if (action === 'access') return this.#context.access(this.#id);
    if (action === 'hide') return this.#context.hide(this.#id);
    if (action === 'save-real') return this.#context.saveReal(this.#id);
    if (action === 'outside') {
      if (this.#copy) await this.#context.desk.save(this.#copy);
      return this.#context.outside(this.#id);
    }
    if (action === 'undo-agent') {
      const { writer } = this.#copy ?? {};
      const { before } = this.#last ?? {};
      this.#said('');
      if (writer?.kind === 'sheet') return writer.takeBack();
      if (writer?.kind === 'scene') return before ? writer.takeBack(parseScene(before)) : undefined;
      for (let step = 0; writer && 'use' in writer && step < 60 && writer.text() !== before; step++)
        writer.use('history.undo');
    }
    if (action === 'keep') this.#said('');
  }

  agentChanged(id: string, name: string, count: number, before: string): void {
    const copy = this.#copy;
    if (id !== copy?.id || !count) return;
    this.#said(`${name} changed ${count} ${count === 1 ? 'place' : 'places'}.`);
    this.#last = { before, changes: copy.changes };
  }
  #said(text: string): void {
    this.#last = undefined;
    if (!text) this.#copy?.writer.mark(new Set<never>());
    const bar = this.#find('.doc-change');
    bar.hidden = !text;
    this.#find('.doc-change span').textContent = text;
  }

  /** The bar follows the caret. */
  moved(id: string): void {
    const copy = this.#copy;
    if (!copy || id !== copy.id) return;
    if (this.#last && this.#last.changes !== copy.changes) this.#said('');
    // Words written since are not in what is shown.
    if (this.#shownReal !== undefined && this.#shownReal !== copy.changes) this.#plain();
    const state = this.#find('.doc-state');
    if (state.textContent !== saveText[copy.state]) state.textContent = saveText[copy.state];
    // A spreadsheet has its own bar.
    if (copy.writer.kind !== 'document') return;
    const { style, on, undo, redo } = copy.writer.state();
    const active = new Set<string>(on);
    for (const button of this.#root.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
      const name = button.dataset.tool ?? '';
      if (name === 'history.undo') button.disabled = !undo;
      else if (name === 'history.redo') button.disabled = !redo;
      else if (name !== 'table.insert') button.ariaPressed = String(active.has(name));
    }
    const known = paragraphStyles.some(([value]) => value === style);
    this.#find<HTMLSelectElement>('.doc-style').value = known ? style : 'Normal';
  }

  /** The app was drawn again. Leaving the conversation closes the document. */
  rendered(): void {
    const found = this.#id ? this.#context.find(this.#id) : undefined;
    const shown = !!found && this.#context.beside(found.roomId);
    if (this.#id && !shown) return void this.close().catch(this.#context.failed);
    const split = shown && innerWidth >= splitFrom;
    const page = window.document;
    if (shown) {
      const dock = page.querySelector<HTMLElement>('.dock-slot');
      const side = dock && dock.offsetHeight > dock.offsetWidth ? dock.offsetWidth : 12;
      page.documentElement.style.setProperty(
        '--document-start',
        side + (split ? chatWidth(side) : 0) + 'px',
      );
      const title = this.#find<HTMLInputElement>('.doc-title');
      if (page.activeElement !== title) title.value = found.title;
      const readers = this.#find('[data-document="access"]');
      const label = this.#context.readers(found.id) || 'Access';
      if (readers.textContent !== label) readers.textContent = label;
    }
    page.body.toggleAttribute('data-document-beside', split);
    if (shown) this.#fit();
  }
}
