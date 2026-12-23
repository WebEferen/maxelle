/** What a card needs to draw a page: the fonts and the pictures, which come in later. */
import type { Scene } from '@maxelle/core';
import { dataUrl, loadSceneFonts } from './scene/fonts.js';

interface Source {
  load(fileId: string): Promise<Blob>;
  /** Something arrived, so the cards can be drawn better. */
  arrived(): void;
}

let source: Source | undefined;
let fonts: 'no' | 'loading' | 'ready' = 'no';
const urls = new Map<string, string>();

export function picturesFrom(next: Source): void {
  source = next;
}

/** The pictures of a page that are here now, and a word that changes when more come. */
export function pagePictures(page: Scene['pages'][number]): {
  images: ReadonlyMap<string, string>;
  state: string;
} {
  if (fonts === 'no' && source) {
    fonts = 'loading';
    void loadSceneFonts().then(() => {
      fonts = 'ready';
      source?.arrived();
    });
  }
  const images = new Map<string, string>();
  for (const item of page.items) {
    if (item.type !== 'image') continue;
    const known = urls.get(item.file);
    if (known) images.set(item.file, known);
    else if (known === undefined && source) {
      urls.set(item.file, '');
      source
        .load(item.file)
        .then(dataUrl)
        .then((url) => {
          urls.set(item.file, url);
          source?.arrived();
        })
        // The place of a picture that is gone stays marked. It is asked for again next time.
        .catch(() => setTimeout(() => urls.delete(item.file), 30_000));
    }
  }
  return { images, state: fonts + [...images.keys()].join() };
}

const types: readonly [string, readonly number[], number][] = [
  ['image/png', [0x89, 0x50, 0x4e, 0x47], 0],
  ['image/jpeg', [0xff, 0xd8, 0xff], 0],
  ['image/gif', [0x47, 0x49, 0x46, 0x38], 0],
  ['image/webp', [0x57, 0x45, 0x42, 0x50], 8],
];
/** What the bytes are, whatever the name says. Undefined when they are no picture we draw. */
export const pictureType = (data: Uint8Array): string | undefined =>
  types.find(([, mark, at]) => mark.every((byte, index) => data[at + index] === byte))?.[0];
