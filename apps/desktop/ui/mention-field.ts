import { mentionSpans } from '@maxelle/core';
import { escapeText } from '@maxelle/design-system';

export interface Span {
  start: number;
  end: number;
}
export interface FieldEdit extends Span {
  /** Put in place of the range. */
  text: string;
  /** Where the caret stands afterwards, when not after the text. */
  caret?: number;
}

const letterFirst = /^[\p{L}\p{N}_]/u;
const letterLast = /[\p{L}\p{N}_.]$/u;

/**
 * A named chat is one piece: it goes as a whole and nothing is typed into it. Nothing is returned
 * when the field can do the edit by itself.
 */
export function pieceEdit(
  value: string,
  { start, end }: Span,
  spans: readonly Span[],
  type: string,
  text = '',
): FieldEdit | undefined {
  if (start !== end) {
    const cut = spans.filter((span) => span.start < end && span.end > start);
    const from = Math.min(start, ...cut.map((span) => span.start));
    const to = Math.max(end, ...cut.map((span) => span.end));
    if (from === start && to === end) return undefined;
    return { start: from, end: to, text };
  }
  const one = type === 'deleteContentBackward' || type === 'deleteWordBackward';
  if (one) {
    // The space that came with the name goes with it.
    const found = spans.find(
      (span) =>
        span.start < start &&
        (start <= span.end || (start === span.end + 1 && value[span.end] === ' ')),
    );
    return found && { start: found.start, end: Math.max(start, found.end), text: '' };
  }
  if (type === 'deleteContentForward' || type === 'deleteWordForward') {
    const found = spans.find((span) => span.start <= start && start < span.end);
    return found && { ...found, text: '' };
  }
  if (!text) return undefined;
  const inside = spans.find((span) => span.start < start && start <= span.end);
  if (inside) {
    // A letter right after the name would make it another word.
    const gap = letterFirst.test(text) ? ' ' : '';
    if (start === inside.end && !gap) return undefined;
    return { start: inside.end, end: inside.end, text: gap + text };
  }
  if (letterLast.test(text) && spans.some((span) => span.start === start))
    return { start, end: start, text: text + ' ', caret: start + text.length };
  return undefined;
}

/** A caret put inside a name leaves it on the side it was heading to. */
export function caretOutside(caret: number, before: number, spans: readonly Span[]): number {
  const span = spans.find((entry) => entry.start < caret && caret < entry.end);
  if (!span) return caret;
  if (before <= span.start) return span.end;
  if (before >= span.end) return span.start;
  return caret - span.start < span.end - caret ? span.start : span.end;
}

const copied = ['font', 'letterSpacing', 'padding', 'borderWidth', 'textAlign'] as const;

/** Shows the chats named in a text field as badges and keeps them whole. */
export function createMentionField(titles: (field: HTMLTextAreaElement) => readonly string[]) {
  let caret = 0;
  let own = false;
  const spansOf = (field: HTMLTextAreaElement) => {
    const known = field.value.includes('#') ? titles(field) : [];
    return known.length ? mentionSpans(field.value, known, '#') : [];
  };

  /** The badges are drawn on a copy of the text that lies under the field. */
  function draw(field: HTMLTextAreaElement) {
    const spans = spansOf(field);
    const last = field.previousElementSibling;
    let under = last instanceof HTMLElement && last.matches('.field-marks') ? last : undefined;
    if (!spans.length) return under?.remove();
    if (!under) {
      under = document.createElement('div');
      under.className = 'field-marks';
      under.setAttribute('aria-hidden', 'true');
      field.before(under);
    }
    const look = getComputedStyle(field);
    for (const name of copied) under.style[name] = look[name];
    // Not lineHeight above: "font" resets it.
    under.style.lineHeight = look.lineHeight;
    under.style.top = field.offsetTop + 'px';
    under.style.left = field.offsetLeft + 'px';
    // A scrollbar takes its width from the text.
    under.style.width = field.clientWidth + 2 * field.clientLeft + 'px';
    under.style.height = field.offsetHeight + 'px';
    let html = '';
    let from = 0;
    for (const { start, end } of spans) {
      html += `${escapeText(field.value.slice(from, start))}<span>${escapeText(field.value.slice(start, end))}</span>`;
      from = end;
    }
    under.innerHTML = html + escapeText(field.value.slice(from)) + '\n';
    under.scrollTop = field.scrollTop;
  }

  return {
    draw,
    install(root: Document) {
      root.addEventListener('beforeinput', (event) => {
        const field = event.target;
        if (own || event.isComposing || !(field instanceof HTMLTextAreaElement)) return;
        const typed = /^(?:insertText|insertLineBreak|insertFromPaste|insertReplacementText)$/;
        const cuts = event.inputType.startsWith('delete');
        if (!cuts && !typed.test(event.inputType)) return;
        const text = cuts
          ? ''
          : event.inputType === 'insertLineBreak'
            ? '\n'
            : (event.data ?? event.dataTransfer?.getData('text/plain') ?? '');
        const spans = spansOf(field);
        if (!spans.length) return;
        const at = { start: field.selectionStart, end: field.selectionEnd };
        const edit = pieceEdit(field.value, at, spans, event.inputType, text);
        if (!edit) return;
        event.preventDefault();
        own = true;
        try {
          field.setSelectionRange(edit.start, edit.end);
          // Unlike setRangeText, this keeps undo working.
          document.execCommand(edit.text ? 'insertText' : 'delete', false, edit.text);
        } finally {
          own = false;
        }
        if (edit.caret !== undefined) field.setSelectionRange(edit.caret, edit.caret);
      });
      root.addEventListener('selectionchange', () => {
        const field = document.activeElement;
        if (own || !(field instanceof HTMLTextAreaElement)) return;
        const { selectionStart: start, selectionEnd: end } = field;
        const next = start === end ? caretOutside(start, caret, spansOf(field)) : start;
        caret = next;
        if (next !== start) field.setSelectionRange(next, next);
      });
      root.addEventListener(
        'scroll',
        ({ target }) => {
          if (!(target instanceof HTMLTextAreaElement)) return;
          const under = target.previousElementSibling;
          if (under?.matches('.field-marks')) under.scrollTop = target.scrollTop;
        },
        { capture: true, passive: true },
      );
    },
  };
}
