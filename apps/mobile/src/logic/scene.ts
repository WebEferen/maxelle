import { pageSvg, roughMeasure, xml, type Scene } from '@maxelle/core';

export interface Picture {
  id: string;
  name: string;
  data: Uint8Array;
}

export function base64(data: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < data.length; at += 0x8000)
    binary += String.fromCharCode(...data.subarray(at, at + 0x8000));
  return btoa(binary);
}

const types: Record<string, string> = { jpg: 'jpeg', jpeg: 'jpeg', webp: 'webp', gif: 'gif' };

/** Every page of a presentation or canvas as a drawing, with the pictures inside it. */
export function drawings(scene: Scene, pictures: readonly Picture[]): string[] {
  const images = new Map(
    pictures.map(({ id, name, data }) => [
      id,
      `data:image/${types[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? 'png'};base64,${base64(data)}`,
    ]),
  );
  return scene.pages.map((page, index) =>
    pageSvg(page, { theme: scene.theme, measure: roughMeasure, images, ids: `p${index}-` }),
  );
}

/** One file that any browser opens, to share or keep. */
export const drawingsPage = (title: string, pages: readonly string[]): string =>
  `<!doctype html><meta charset="utf-8"><title>${xml(title)}</title>` +
  '<style>body{margin:0;background:#111}svg{display:block;width:100%;height:auto;max-width:1280px;margin:0 auto 12px}</style>' +
  pages.join('');
