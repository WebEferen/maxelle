/** Hiding personal data in a document. Everything here happens on this computer. */
import {
  addDocument,
  addSelection,
  fileKind,
  findHits,
  findPersonalData,
  findByRules,
  hiddenEntries,
  hideSwaps,
  markAnonymised,
  modelStaysHere,
  newestVersion,
  newId,
  restoreSwaps,
  setDocumentAccess,
  withModel,
  setStays,
  type Candidate,
  type HiddenEntry,
  type MessageFile,
  type ModelSpan,
  type Swap,
  type WorkDocument,
  type Workspace,
} from '@maxelle/core';
import type { FileUnit, OfficeKind } from './anonymise-files.js';
import { fileNameOf } from './desk.js';
import { modelSpans } from './anonymise-model.js';
import {
  hiddenCount,
  realText,
  readingView,
  reviewText,
  reviewView,
  type ReadBy,
} from './views/anonymise.js';

const mostLetters = 600_000;
const suffix = ' (hidden)';

interface Host {
  current(): Workspace;
  commit(change: (state: Workspace) => Workspace): Promise<void>;
  request(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<unknown>;
  bytes(fileId: string): Promise<Uint8Array>;
  keep(name: string, data: Uint8Array, text: string): Promise<MessageFile>;
  /** Keeps what is being written, so the newest words are the ones read. */
  save(): Promise<void>;
  modal(title: string, body: string): void;
  close(): void;
  notice(text: string): void;
  open(id: string): Promise<void>;
  /** Shows where the model is downloaded. */
  models(): Promise<void>;
}

interface Review {
  id: string;
  kind: OfficeKind;
  data: Uint8Array;
  units: FileUnit[];
  candidates: Candidate[];
  /** What was hidden in the document before, when it is a copy itself. */
  earlier: HiddenEntry[];
}

const route = (id: string) => '/v1/hidden/' + id;
const replaced = (text: string, swaps: readonly Swap[]) =>
  findHits(text, swaps)
    .reverse()
    .reduce((value, { start, end, to }) => value.slice(0, start) + to + value.slice(end), text);

/** The words of a copy, read the way an imported file is, so a broken one is never kept. */
async function textOf(data: Uint8Array, kind: OfficeKind): Promise<string> {
  if (kind === 'docx') return (await import('./writer.js')).readWord(data);
  const [{ SheetWriter }, { decodeText }] = await Promise.all([
    import('./sheet.js'),
    import('./files.js'),
  ]);
  const csv = kind === 'csv' ? (decodeText(data, true) ?? '') : undefined;
  const sheet = new SheetWriter(data, csv, { changed() {}, moved() {}, failed() {} });
  await sheet.ready();
  try {
    return sheet.text();
  } finally {
    sheet.close();
  }
}

export class Anonymiser {
  readonly #host: Host;
  #review: Review | undefined;
  /** Text selected in the review, kept while the focus moves to the button. */
  #selected = '';
  /** Goes up when the dialog closes, so a reading nobody waits for stops. */
  #run = 0;

  constructor(host: Host) {
    this.#host = host;
    document.addEventListener('selectionchange', () => this.#follow());
  }

  #document(id: string): WorkDocument {
    const found = this.#host.current().documents?.find((entry) => entry.id === id);
    if (!found) throw new Error('This document is no longer here.');
    return found;
  }

  async #read(id: string) {
    await this.#host.save();
    const { file } = newestVersion(this.#document(id));
    const kind = fileKind(file.name) as OfficeKind;
    const [{ readUnits }, data] = await Promise.all([
      import('./anonymise-files.js'),
      this.#host.bytes(file.id).catch(() => {
        throw new Error('This document is on another computer.');
      }),
    ]);
    return { kind, data, units: readUnits(data, kind) };
  }

  /** The table of one copy. Undefined when it is not here or cannot be opened. */
  async table(id: string): Promise<{ table: HiddenEntry[] | undefined; durable: boolean }> {
    // A table that cannot be asked for is one that is not there; the document still opens.
    const { table, durable } = (await this.#host
      .request('GET', route(id))
      .catch(() => ({ table: null, durable: false }))) as {
      table: HiddenEntry[] | null;
      durable: boolean;
    };
    return { table: table ?? undefined, durable };
  }
  forget = (id: string): Promise<unknown> => this.#host.request('DELETE', route(id));

  async start(id: string): Promise<void> {
    const { title, anonymised, access } = this.#document(id);
    const { kind, data, units } = await this.#read(id);
    units.unshift({ text: title, where: 'Title' });
    if (units.reduce((sum, { text }) => sum + text.length, 0) > mostLetters)
      throw new Error('This document is too long to review on one page.');
    const run = ++this.#run;
    let readBy: ReadBy = 'rules';
    let spans: ModelSpan[][] | undefined;
    try {
      spans = await modelSpans(
        (method, path, body) => this.#host.request(method, path, body),
        units,
        (done) => {
          if (run !== this.#run) return false;
          this.#host.modal('Hide personal data', readingView(done));
          return true;
        },
      );
      if (spans) readBy = 'model';
    } catch {
      readBy = 'failed';
    }
    if (run !== this.#run) return;
    const candidates = await findPersonalData(units, [
      spans ? withModel(units, spans) : findByRules,
    ]);
    const earlier = (anonymised && (await this.table(id)).table) || [];
    this.#review = { id, kind, data, units, candidates, earlier };
    this.#selected = '';
    const state = this.#host.current();
    const readers = access === 'all' ? state.agents.map((agent) => agent.id) : (access ?? []);
    const offerShare = readers.some((agent) => !modelStaysHere(state, agent));
    this.#host.modal('Hide personal data', reviewView(units, candidates, offerShare, readBy));
    document.querySelector<HTMLElement>('.pd-mark')?.focus();
  }
  closed(): void {
    this.#run++;
    this.#review = undefined;
  }

  #follow(): void {
    const text = this.#review && document.querySelector('.pd-text');
    const selection = window.getSelection();
    if (!text || !selection?.rangeCount || !text.contains(selection.anchorNode)) return;
    const held = document.createElement('div');
    held.append(selection.getRangeAt(0).cloneContents());
    for (const tag of held.querySelectorAll('.pd-as')) tag.remove();
    for (const line of held.querySelectorAll('p, h3, .pd-cell')) line.append('\n');
    this.#selected = selection.isCollapsed ? '' : (held.textContent ?? '');
  }

  #draw(focus?: number): void {
    const review = this.#review;
    const text = document.querySelector<HTMLElement>('.pd-text');
    if (!review || !text) return;
    const top = text.scrollTop;
    text.innerHTML = reviewText(review.units, review.candidates);
    text.scrollTop = top;
    this.#count();
    if (focus !== undefined) text.querySelector<HTMLElement>(`[data-id="${focus}"]`)?.focus();
  }
  #count(): void {
    const review = this.#review;
    const count = document.querySelector('.pd-count');
    if (!review || !count) return;
    count.textContent = hiddenCount(review.candidates);
    const make = document.querySelector<HTMLButtonElement>('[data-action="anonymise-make"]');
    if (make) make.disabled = !review.candidates.some(({ hidden }) => hidden);
  }

  /** The words typed into the field, or else the ones selected in the text. */
  add(typed: string): void {
    const review = this.#review;
    if (!review) return;
    const words = typed.trim() || this.#selected;
    if (words.length > 500) throw new Error('Select a shorter piece of text.');
    const next = addSelection(review.candidates, words, review.units);
    if (!next)
      throw new Error(
        words.trim()
          ? 'These words do not stand in the text as whole words.'
          : 'Select some text first, or type it.',
      );
    review.candidates = next.candidates;
    this.#selected = '';
    window.getSelection()?.removeAllRanges();
    const field = document.querySelector<HTMLInputElement>('#anonymise-add input');
    if (field) field.value = '';
    const error = document.querySelector<HTMLElement>('#dialog-error');
    if (error) error.hidden = true;
    this.#draw(next.added[0]);
  }

  async action(action: string, id: string): Promise<void> {
    const review = this.#review;
    if (action === 'anonymise-start') return this.start(id);
    if (!review) return;
    if (action === 'anonymise-mark') {
      const index = Number(id);
      review.candidates = review.candidates.map((item, at) =>
        at === index ? { ...item, hidden: !item.hidden } : item,
      );
      // Changed in place, so the focus and the scroll stay where they are.
      const { hidden, replacement } = review.candidates[index]!;
      for (const mark of document.querySelectorAll(`.pd-mark[data-id="${index}"]`)) {
        mark.setAttribute('aria-pressed', String(hidden));
        mark.querySelector('.pd-as')!.textContent = hidden ? replacement : 'kept';
      }
      return this.#count();
    }
    if (action === 'anonymise-all' || action === 'anonymise-none') {
      const hidden = action === 'anonymise-all';
      review.candidates = review.candidates.map((item) => ({ ...item, hidden }));
      return this.#draw();
    }
    if (action === 'anonymise-make') return this.#make(review);
    if (action === 'anonymise-model') {
      this.#host.close();
      return this.#host.models();
    }
  }

  async #make({ id, kind, data, candidates, earlier }: Review): Promise<void> {
    const share = document.querySelector<HTMLInputElement>('#pd-share')?.checked === true;
    const { hideInFile } = await import('./anonymise-files.js');
    const made = hideInFile(data, kind, candidates);
    const source = this.#document(id);
    const swaps = hideSwaps(candidates);
    const title = replaced(source.title, swaps).replace(/ \(hidden\)$/, '') + suffix;
    const { readUnits } = await import('./anonymise-files.js');
    const added = hiddenEntries(
      readUnits(data, kind).map(({ text }) => text),
      candidates,
    );
    const table = [
      ...earlier.filter((old) => !added.some((item) => item.replacement === old.replacement)),
      ...added,
    ];
    const file = await this.#host.keep(fileNameOf(title, kind), made, await textOf(made, kind));
    const copy = newId();
    // The table comes first: a copy whose real values are lost cannot be turned back.
    const { durable } = (await this.#host.request('POST', route(copy), { table })) as {
      durable: boolean;
    };
    try {
      await this.#host.commit((state) => {
        let next = addDocument(state, { id: copy, title, roomId: '', file });
        next = markAnonymised(next, copy, id);
        if (share && source.access)
          next = setDocumentAccess(setDocumentAccess(next, copy, source.access), id, undefined);
        return next;
      });
    } catch (error) {
      await this.forget(copy);
      throw error;
    }
    this.closed();
    this.#host.close();
    await this.#host.open(copy);
    this.#host.notice(
      durable
        ? 'The copy is ready. The original did not change.'
        : 'The copy is ready. This computer forgets the real values when Maxelle closes.',
    );
  }

  /** The text of a copy with the real values, for the screen only. */
  async realView(id: string): Promise<string> {
    const { table } = await this.table(id);
    if (!table) throw new Error('The table of hidden values cannot be opened.');
    return realText((await this.#read(id)).units, table);
  }

  async saveReal(id: string): Promise<void> {
    const { table } = await this.table(id);
    if (!table) throw new Error('The table of hidden values cannot be opened.');
    const { kind, data } = await this.#read(id);
    const { restoreInFile } = await import('./anonymise-files.js');
    const made = restoreInFile(data, kind, table);
    const title =
      replaced(this.#document(id).title, restoreSwaps(table)).replace(/ \(hidden\)$/, '') +
      ' (real data)';
    const file = await this.#host.keep(fileNameOf(title, kind), made, await textOf(made, kind));
    const next = newId();
    await this.#host.commit((state) =>
      setStays(addDocument(state, { id: next, title, roomId: '', file }), next, 'real'),
    );
    await this.#host.open(next);
    this.#host.notice('Saved as a new document with the real data.');
  }
}
