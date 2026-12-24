// What a Word file says, as blocks a phone can draw. Looks only: nothing in it is run or followed.
import { strFromU8, unzipSync } from 'fflate';
import { entity, maxText } from '../../../desktop/ui/office.js';

export interface Run {
  text: string;
  bold?: true;
  italic?: true;
}
export type Block =
  | { kind: 'heading'; level: 1 | 2 | 3; runs: Run[] }
  | { kind: 'paragraph' | 'item'; runs: Run[] }
  | { kind: 'table'; rows: string[][] };

const words = (xml: string) =>
  xml.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) =>
    name
      ? (entity[name] ?? all)
      : String.fromCodePoint(Math.min(0x10ffff, dec ? Number(dec) : parseInt(hex, 16))),
  );
const on = (run: string, tag: 'b' | 'i') =>
  new RegExp(`<w:${tag}(?:\\s+w:val="(?!false|0)[^"]*")?\\s*/>`).test(run);

function runs(paragraph: string): Run[] {
  return [...paragraph.matchAll(/<w:r[ >][\s\S]*?<\/w:r>/g)].flatMap(([run]) => {
    const text = [...run.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g)]
      .map(([tag, said]) => (tag === '<w:tab/>' ? '\t' : tag === '<w:br/>' ? '\n' : words(said!)))
      .join('');
    if (!text) return [];
    const found: Run = { text };
    if (on(run, 'b')) found.bold = true;
    if (on(run, 'i')) found.italic = true;
    return [found];
  });
}

const textOf = (xml: string) =>
  [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
    .map(([paragraph]) =>
      runs(paragraph)
        .map((run) => run.text)
        .join(''),
    )
    .join('\n');

export function readWord(data: Uint8Array): Block[] {
  let budget = 60_000_000;
  const parts = unzipSync(data, {
    // The size is checked before unpacking, so a small file cannot fill the memory.
    filter: ({ name, originalSize }) =>
      name === 'word/document.xml' && (budget -= originalSize) > 0,
  });
  const xml = parts['word/document.xml'];
  if (!xml) throw new Error('This document could not be read.');
  let room = maxText;
  const blocks: Block[] = [];
  const found = strFromU8(xml).matchAll(
    /<w:tbl>[\s\S]*?<\/w:tbl>|<w:p\/>|<w:p[ >][\s\S]*?<\/w:p>/g,
  );
  for (const [block] of found) {
    if (room <= 0) break;
    if (block.startsWith('<w:tbl>')) {
      const rows = [...block.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map(([row]) =>
        [...row.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map(([cell]) => textOf(cell)),
      );
      room -= rows.flat().join('').length;
      blocks.push({ kind: 'table', rows });
      continue;
    }
    const said = runs(block);
    if (!said.length) continue;
    room -= said.reduce((sum, run) => sum + run.text.length, 0);
    const style = /<w:pStyle w:val="([^"]*)"/.exec(block)?.[1] ?? '';
    const level = style === 'Title' ? 1 : Number(/^Heading(\d)/.exec(style)?.[1] ?? 0);
    blocks.push(
      level
        ? { kind: 'heading', level: Math.min(3, level) as 1 | 2 | 3, runs: said }
        : { kind: /<w:numPr[\s/>]/.test(block) ? 'item' : 'paragraph', runs: said },
    );
  }
  return blocks;
}
