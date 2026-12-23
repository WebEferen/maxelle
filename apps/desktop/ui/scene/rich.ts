// The text being written in place: drawn from the item and its runs, read back as plain words.
import { fonts, resolveColor, textSpans, xml, type TextItem, type ThemeName } from '@maxelle/core';

export function showText(box: HTMLElement, item: TextItem, theme: ThemeName, zoom: number): void {
  const face = fonts[item.font];
  box.style.fontFamily = `'${face.family}', '${face.office}', ${face.fallback}`;
  box.innerHTML =
    textSpans(item, 0, item.text.length)
      .map(
        (span) =>
          `<span style="font-size:${span.size * zoom}px;font-weight:${span.bold ? 'bold' : 'normal'};font-style:${span.italic ? 'italic' : 'normal'};color:${resolveColor(span.color, theme)}${span.link ? ';text-decoration:underline' : ''}">${xml(span.text)}</span>`,
      )
      .join('') +
    // Without it the caret has no place on an empty last line.
    (!item.text || item.text.endsWith('\n') ? '<br data-end>' : '');
}

export function readText(box: Node): string {
  let text = '';
  const walk = (node: Node) => {
    if (node instanceof Text) text += node.data;
    else if (node instanceof HTMLBRElement) {
      if (!node.hasAttribute('data-end') && node !== box.lastChild) text += '\n';
    } else node.childNodes.forEach(walk);
  };
  walk(box);
  return text;
}

/** Where the selection lies, counted in letters of the text. */
export function readRange(box: HTMLElement): [number, number] | undefined {
  const selection = getSelection();
  if (!selection?.rangeCount) return undefined;
  const range = selection.getRangeAt(0);
  if (!box.contains(range.startContainer) || !box.contains(range.endContainer)) return undefined;
  const upTo = (node: Node, offset: number) => {
    const before = document.createRange();
    before.setStart(box, 0);
    before.setEnd(node, offset);
    const holder = document.createElement('div');
    holder.append(before.cloneContents(), document.createTextNode(''));
    return readText(holder).length;
  };
  return [upTo(range.startContainer, range.startOffset), upTo(range.endContainer, range.endOffset)];
}

export function selectRange(box: HTMLElement, from: number, to: number): void {
  const spot = (offset: number): [Node, number] => {
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    let left = offset;
    let last: Text | undefined;
    for (
      let node = walker.nextNode() as Text | null;
      node;
      node = walker.nextNode() as Text | null
    ) {
      if (left <= node.length) return [node, left];
      left -= node.length;
      last = node;
    }
    return last ? [last, last.length] : [box, 0];
  };
  const range = document.createRange();
  range.setStart(...spot(from));
  range.setEnd(...spot(to));
  const selection = getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}
