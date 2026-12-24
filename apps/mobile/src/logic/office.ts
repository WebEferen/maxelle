import { parseScene, sceneWords, type Scene } from '@maxelle/core';
import { readOffice } from '../../../desktop/ui/office.js';
import { parseCsv } from './csv.js';
import { readWord, type Block } from './word.js';

const kinds: Record<string, string> = {
  docx: 'Document',
  xlsx: 'Spreadsheet',
  csv: 'Spreadsheet',
  md: 'Markdown',
  txt: 'Text',
  maxslides: 'Presentation',
  pptx: 'Presentation',
  maxcanvas: 'Canvas',
  html: 'Web page',
};
export const ending = (name: string) => name.slice(name.lastIndexOf('.') + 1).toLowerCase();

export const documentKind = (name: string): string => kinds[ending(name)] ?? 'Document';

export interface Sheet {
  name: string;
  rows: string[][];
}
/** A document in the form the phone draws it. */
export type Reading =
  | { kind: 'markdown' | 'text' | 'web'; text: string }
  | { kind: 'word'; blocks: Block[] }
  | { kind: 'sheets'; sheets: Sheet[] }
  | { kind: 'scene'; scene: Scene };

function sheets(name: string, data: Uint8Array): Sheet[] {
  if (ending(name) === 'csv')
    return [{ name: '', rows: parseCsv(new TextDecoder().decode(data), 2000) }];
  const found: Sheet[] = [];
  for (const line of readOffice(data, 'xlsx').split('\n')) {
    const title = /^\[(.*)\]$/.exec(line)?.[1];
    if (title !== undefined) found.push({ name: title, rows: [] });
    else if (line) found.at(-1)?.rows.push(line.split('\t'));
  }
  return found;
}

export function readDocument(name: string, data: Uint8Array): Reading {
  const kind = ending(name);
  if (kind === 'docx') return { kind: 'word', blocks: readWord(data) };
  if (kind === 'xlsx' || kind === 'csv') return { kind: 'sheets', sheets: sheets(name, data) };
  if (kind === 'pptx') return { kind: 'text', text: readOffice(data, 'pptx') };
  const text = new TextDecoder().decode(data);
  if (kind === 'maxslides' || kind === 'maxcanvas')
    return { kind: 'scene', scene: parseScene(text) };
  return { kind: kind === 'md' ? 'markdown' : kind === 'html' ? 'web' : 'text', text };
}

const tags = (html: string) =>
  html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/(p|div|li|h\d|tr)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '');

/** The words alone, to tell what changed. */
export function documentWords(reading: Reading): string {
  if (reading.kind === 'word')
    return reading.blocks
      .map((block) =>
        block.kind === 'table'
          ? block.rows.map((row) => row.join('\t')).join('\n')
          : block.runs.map((run) => run.text).join(''),
      )
      .join('\n');
  if (reading.kind === 'sheets')
    return reading.sheets
      .map(({ name, rows }) => [name, ...rows.map((row) => row.join('\t'))].join('\n'))
      .join('\n');
  if (reading.kind === 'scene') return sceneWords(reading.scene);
  if (reading.kind === 'markdown')
    return reading.text
      .replace(/\*\*|`/g, '')
      .replace(/^#{1,6} |^> /gm, '')
      .replace(/^(\s*)[-*] /gm, '$1• ');
  return reading.kind === 'web' ? tags(reading.text) : reading.text;
}

export const sizeText = (bytes: number): string =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
