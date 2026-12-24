/** A document as a file other programs open. */
import type { KindId } from './kinds.js';
import type { AnyWriter } from './kinds.js';
import type { ExportFormat } from './scene/export.js';

export interface ExportChoice {
  id: string;
  label: string;
}

export function exportChoices(kind: KindId, name: string): ExportChoice[] {
  const pdf = { id: 'pdf', label: 'PDF' };
  const file = (label: string) => ({ id: 'file', label });
  if (kind === 'slides')
    return [{ id: 'pptx', label: 'PowerPoint' }, pdf, { id: 'png', label: 'PNG pictures' }];
  if (kind === 'canvas')
    return [
      pdf,
      { id: 'png', label: 'PNG pictures' },
      { id: 'svg', label: 'SVG drawing' },
      { id: 'svg-small', label: 'SVG without fonts' },
    ];
  if (kind === 'text') return [file(/\.txt$/i.test(name) ? 'Text file' : 'Markdown file'), pdf];
  if (kind === 'web') return [file('HTML file'), pdf];
  return [file(kind === 'sheet' ? 'Excel file' : 'Word file'), pdf];
}

export async function exportDocument(
  writer: AnyWriter,
  format: string,
  { title, ending, image }: { title: string; ending: string; image(id: string): Promise<Blob> },
): Promise<{ name: string; data: Uint8Array }> {
  const stem =
    title
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
      .replace(/^[.\s-]+/, '')
      .trim() || 'Document';
  if (writer.kind === 'scene' && format !== 'file') {
    const { exportScene } = await import('./scene/export.js');
    const files = await exportScene(writer.scene, format as ExportFormat, {
      title: stem,
      image,
    });
    if (files.length === 1) return files[0]!;
    const { zipSync } = await import('fflate');
    // Pictures and drawings of pages gain little from another round of packing.
    const data = zipSync(Object.fromEntries(files.map((file) => [file.name, file.data])), {
      level: 1,
    });
    return { name: `${stem}.zip`, data };
  }
  if (format === 'pdf') return { name: `${stem}.pdf`, data: await asPdf(writer, stem, ending) };
  return { name: `${stem}.${ending}`, data: await writer.save() };
}

async function asPdf(writer: AnyWriter, title: string, ending: string): Promise<Uint8Array> {
  if (writer.kind === 'document') {
    const { wordPdf } = await import('./page-pdf.js');
    return wordPdf(await writer.save(), title, navigator.language);
  }
  if (writer.kind === 'sheet') {
    const { sheetPdf } = await import('./sheet-pdf.js');
    if (writer.book.hasFormulas) await writer.calculate();
    return sheetPdf(writer.book, title);
  }
  if (ending === 'html') {
    const { webPdf } = await import('./page-pdf.js');
    return webPdf(writer.text(), title);
  }
  const { makePdf } = await import('./documents.js');
  return makePdf(writer.text(), title);
}
