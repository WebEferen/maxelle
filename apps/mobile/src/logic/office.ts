import { readOffice } from '../../../desktop/ui/office.js';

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
const ending = (name: string) => name.slice(name.lastIndexOf('.') + 1).toLowerCase();

export const documentKind = (name: string): string => kinds[ending(name)] ?? 'Document';

/** Whether the words can be shown on the phone. */
export const opensHere = (name: string): boolean =>
  ['docx', 'xlsx', 'csv', 'md', 'txt'].includes(ending(name));

export function documentText(name: string, data: Uint8Array): string {
  const kind = ending(name);
  if (kind === 'docx' || kind === 'xlsx') return readOffice(data, kind);
  return new TextDecoder().decode(data);
}

export const sizeText = (bytes: number): string =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
