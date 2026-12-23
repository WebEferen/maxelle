/** The text of a Markdown or HTML file as lines an agent can name, with its own undo. */
import type { DocumentEdit } from '@maxelle/core';

export interface Line {
  id: string;
  text: string;
}
export type Applied = 'done' | 'changed-meanwhile';

const listed = /^\s*(?:[-*+]\s|\d{1,9}[.)]\s|\||>)/;
/** Typing on one line this close together is one step back. */
const sitting = 1000;
const mostSteps = 200;

export class LineBuffer {
  #lines: Line[] = [];
  #next = 0;
  #undo: string[] = [];
  #redo: string[] = [];
  #typed = 0;
  readonly #markdown: boolean;

  constructor(source: string, markdown: boolean) {
    this.#markdown = markdown;
    this.#lines = source.split('\n').map((text) => this.#line(text));
  }

  get source(): string {
    return this.#lines.map(({ text }) => text).join('\n');
  }
  lines(): Line[] {
    return this.#lines.map((line) => ({ ...line }));
  }
  get canUndo(): boolean {
    return !!this.#undo.length;
  }
  get canRedo(): boolean {
    return !!this.#redo.length;
  }

  #line(text: string): Line {
    return { id: 'l' + this.#next++, text };
  }
  #remember(source: string): void {
    this.#undo.push(source);
    if (this.#undo.length > mostSteps) this.#undo.shift();
    this.#redo = [];
  }

  /** Lines that stay keep their ids, so an agent still finds what it was shown. */
  #put(source: string): void {
    const next = source.split('\n');
    const old = this.#lines;
    let start = 0;
    while (start < old.length && start < next.length && old[start]!.text === next[start]) start++;
    let end = 0;
    while (
      end < old.length - start &&
      end < next.length - start &&
      old[old.length - 1 - end]!.text === next[next.length - 1 - end]
    )
      end++;
    const middle = next.slice(start, next.length - end);
    const before = old.slice(start, old.length - end);
    this.#lines = [
      ...old.slice(0, start),
      ...middle.map((text, at) =>
        middle.length === before.length ? { id: before[at]!.id, text } : this.#line(text),
      ),
      ...old.slice(old.length - end),
    ];
  }

  /** What the person wrote. */
  write(source: string, now = Date.now()): boolean {
    const before = this.source;
    if (source === before) return false;
    // A new or removed line is a step of its own too.
    const lines = source.split('\n').length !== this.#lines.length;
    if (lines || now - this.#typed > sitting) this.#remember(before);
    else this.#redo = [];
    this.#typed = now;
    this.#put(source);
    return true;
  }
  /** The next words of the person are a step of their own. */
  pause(): void {
    this.#typed = 0;
  }
  undo(): boolean {
    return this.#step(this.#undo, this.#redo);
  }
  redo(): boolean {
    return this.#step(this.#redo, this.#undo);
  }
  #step(from: string[], to: string[]): boolean {
    const source = from.pop();
    if (source === undefined) return false;
    to.push(this.source);
    this.#put(source);
    this.#typed = 0;
    return true;
  }

  /** The changes of one reply, which are one step to undo. `shown` is the text as it was read. */
  session(shown: readonly Line[]) {
    let remembered = false;
    this.#typed = 0;
    return {
      apply: (edit: DocumentEdit): Applied => {
        const before = this.source;
        if (!this.#apply(edit, shown)) return 'changed-meanwhile';
        if (!remembered && this.source !== before) {
          this.#remember(before);
          remembered = true;
        }
        return 'done';
      },
      end: () => {
        this.#typed = 0;
      },
    };
  }

  #apply(edit: DocumentEdit, shown: readonly Line[]): boolean {
    if (edit.from > shown.length || edit.to > shown.length) return false;
    const place = new Map(this.#lines.map((line, index) => [line.id, index]));
    const wanted = shown.slice(Math.max(0, edit.from - 1), edit.to);
    if (edit.kind !== 'insert')
      for (const line of wanted)
        if (this.#lines[place.get(line.id) ?? -1]?.text !== line.text) return false;
    const first = place.get(wanted[0]?.id ?? '');
    const last = place.get(wanted.at(-1)?.id ?? '');
    if (edit.from > 0 && (first === undefined || last === undefined)) return false;
    const content = edit.kind === 'delete' ? [] : edit.content.split('\n');
    if (edit.kind === 'insert') {
      const at = edit.from === 0 ? 0 : first! + 1;
      const empty = this.#lines.length === 1 && !this.#lines[0]!.text;
      if (empty) this.#splice(0, 1, content);
      else this.#splice(at, 0, this.#apart(content, at));
    } else this.#splice(first!, last! - first! + 1, content);
    if (!this.#lines.length) this.#lines = [this.#line('')];
    return true;
  }
  #splice(at: number, count: number, content: string[]): void {
    this.#lines.splice(at, count, ...content.map((text) => this.#line(text)));
  }
  /** In Markdown a new block needs an empty line around it, or it joins its neighbour. */
  #apart(content: string[], at: number): string[] {
    if (!this.#markdown) return content;
    const joins = (above: string | undefined, below: string | undefined) =>
      !above?.trim() || !below?.trim() || (listed.test(above) && listed.test(below));
    return [
      ...(joins(this.#lines[at - 1]?.text, content[0]) ? [] : ['']),
      ...content,
      ...(joins(content.at(-1), this.#lines[at]?.text) ? [] : ['']),
    ];
  }
}
