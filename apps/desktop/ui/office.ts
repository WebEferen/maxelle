// The words of office files. The phone reads them too, so nothing here needs a browser.
import { strFromU8, unzipSync } from 'fflate';

export const maxText = 400_000;
export const entity: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};
const plain = (value: string) =>
  value
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) =>
      name
        ? (entity[name] ?? all)
        : String.fromCodePoint(Math.min(0x10ffff, dec ? Number(dec) : parseInt(hex, 16))),
    );
const numbered = (names: string[]) =>
  names.sort((a, b) => Number(/\d+/.exec(a)?.[0] ?? 0) - Number(/\d+/.exec(b)?.[0] ?? 0));

/** The words of a Word, Excel or PowerPoint file. */
export function readOffice(data: Uint8Array, kind: 'docx' | 'xlsx' | 'pptx'): string {
  const wanted = {
    docx: /^word\/document\.xml$/,
    xlsx: /^xl\/(?:sharedStrings|workbook|worksheets\/sheet\d+)\.xml$/,
    pptx: /^ppt\/slides\/slide\d+\.xml$/,
  }[kind];
  let budget = 60_000_000;
  const parts = unzipSync(data, {
    // The size is checked before unpacking, so a small file cannot fill the memory.
    filter: ({ name, originalSize }) => wanted.test(name) && (budget -= originalSize) > 0,
  });
  const xml = (name: string) => (parts[name] ? strFromU8(parts[name]) : '');
  if (kind === 'docx')
    return plain(
      xml('word/document.xml')
        .replace(/<w:tab\/>|<\/w:tc>/g, '\t')
        .replace(/<\/w:p>|<w:br\/>/g, '\n'),
    )
      .trim()
      .slice(0, maxText);
  if (kind === 'pptx')
    return numbered(Object.keys(parts))
      .map((name, index) => `[Slide ${index + 1}]\n${plain(xml(name).replace(/<\/a:p>/g, '\n'))}`)
      .join('\n')
      .trim()
      .slice(0, maxText);
  const shared = [...xml('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(([, si]) =>
    plain(si.replace(/<rPh[\s\S]*?<\/rPh>/g, '')),
  );
  const titles = [...xml('xl/workbook.xml').matchAll(/<sheet [^>]*?name="([^"]*)"/g)].map(
    ([, name]) => plain(name),
  );
  const letters = (reference: string) =>
    [...reference.replace(/\d+/g, '')].reduce(
      (sum, letter) => sum * 26 + letter.charCodeAt(0) - 64,
      0,
    );
  return numbered(Object.keys(parts).filter((name) => name.includes('/worksheets/')))
    .map((name, index) => {
      const rows = [...xml(name).matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map(([, row]) => {
        const cells: string[] = [];
        for (const [, about, body = ''] of row.matchAll(/<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const at = letters(/ r="([A-Z]+)/.exec(about)?.[1] ?? '') - 1;
          const value = plain(/<(?:v|is)>([\s\S]*?)<\/(?:v|is)>/.exec(body)?.[1] ?? '');
          if (at >= 0 && at < 500)
            cells[at] = / t="s"/.test(about) ? (shared[Number(value)] ?? '') : value;
        }
        return Array.from(cells, (cell) => cell ?? '').join('\t');
      });
      return `[${titles[index] ?? 'Sheet ' + (index + 1)}]\n${rows.join('\n')}`;
    })
    .join('\n\n')
    .slice(0, maxText);
}
