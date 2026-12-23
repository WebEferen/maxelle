/**
 * What the app knows about each kind of document. The editors load only when one is opened, so
 * everything heavy here is a dynamic import.
 */
import {
  blankScene,
  editInstruction,
  fileKind,
  lineInstruction,
  pageSvg,
  parseScene,
  sceneInstruction,
  sceneWords,
  sheetInstruction,
  stringifyScene,
  writtenScene,
  type Scene,
} from '@maxelle/core';
import type { IconName } from '@maxelle/design-system';
import { measureText } from './scene/fonts.js';
import { pagePictures } from './scene-pictures.js';
import type { SceneWriter } from './scene-writer.js';
import type { SheetWriter } from './sheet.js';
import type { TextWriter } from './text-writer.js';
import { miniSheet, paper, webCard } from './views/previews.js';
import { webText } from './web-frame.js';
import type { Writer } from './writer.js';

export type KindId = 'document' | 'sheet' | 'slides' | 'canvas' | 'web' | 'text';
export type AnyWriter = Writer | SheetWriter | SceneWriter | TextWriter;

export interface WriterContext {
  name: string;
  author: string;
  language: string;
  changed(): void;
  moved(): void;
  failed(error: unknown): void;
  /** A picture kept with this document. */
  image(fileId: string): Promise<Blob>;
  addImage(file: File): Promise<string>;
}
export interface Made {
  data: Uint8Array;
  text: string;
  ending: string;
  /** What the file that was opened holds and this one does not. */
  leftOut?: string[];
}
export interface Importing {
  failed(error: unknown): void;
  addImage(file: File): Promise<string>;
}

export interface Kind {
  id: KindId;
  name: string;
  about: string;
  icon: IconName;
  /** File endings it opens. */
  endings: readonly string[];
  /** Endings whose files in a conversation open in the editor. */
  cards: readonly string[];
  /** The ending a file of this name is saved with. */
  saveAs(name: string): string;
  styles: string;
  /** What the button that leaves the app says. */
  outside: string;
  /** Personal data can be hidden in it. */
  hides: boolean;
  blank(): Promise<Made>;
  open(context: WriterContext): Promise<(data: Uint8Array) => AnyWriter>;
  import(data: Uint8Array, name: string, context: Importing): Promise<Made>;
  /** The page of a card while an agent still writes it. Words on paper when missing. */
  growing?(content: string): string;
  /** Its words are read from the file, because the text kept beside it may be cut short. */
  readsFile?: true;
  /** The picture on its card, from the text kept with the file. */
  preview(text: string): string;
  /** The words of it, for search and agents, from the text kept with the file. */
  read(text: string): string;
  /** How an agent is told to change it. Missing when agents cannot yet. */
  instruction?(title: string): string;
}

const utf8 = (data: Uint8Array) => new TextDecoder().decode(data);
const same = (text: string) => text;
const long = (text: string) => (text.length > 2400 ? text.slice(0, 2400) : text);
const imported = async (name: string, data: Uint8Array): Promise<string> =>
  (await import('./files.js')).decodeText(data, fileKind(name) !== undefined) ?? '';

async function sheetText(data: Uint8Array, name: string, failed: (error: unknown) => void) {
  const { SheetWriter } = await import('./sheet.js');
  const csv = fileKind(name) === 'csv' ? await imported(name, data) : undefined;
  const sheet = new SheetWriter(data, csv, { changed() {}, moved() {}, failed });
  await sheet.ready();
  try {
    return sheet.text();
  } finally {
    sheet.close();
  }
}

const starter = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>New page</title>
    <style>
      body {
        max-width: 40rem;
        margin: 4rem auto;
        padding: 0 1.5rem;
        font: 1rem/1.6 system-ui, sans-serif;
      }
    </style>
  </head>
  <body>
    <h1>New page</h1>
    <p>Write here, or ask an agent to.</p>
  </body>
</html>
`;

/** A file that is its own text: Markdown or HTML. */
function textFile(
  web: boolean,
  about: Pick<Kind, 'id' | 'name' | 'about' | 'icon' | 'endings' | 'cards' | 'outside'> & {
    saveAs(name: string): string;
  },
): Omit<Kind, 'preview' | 'read' | 'instruction'> {
  const made = (text: string, ending: string): Made => ({
    data: new TextEncoder().encode(text),
    text,
    ending,
  });
  return {
    ...about,
    styles: './text.css',
    hides: false,
    async blank() {
      return made(web ? starter : '', about.saveAs(''));
    },
    async open(context) {
      const { TextWriter } = await import('./text-writer.js');
      return (data) => new TextWriter(data, web, context);
    },
    async import(data, name) {
      const { decodeText } = await import('./files.js');
      const text = decodeText(data, true);
      if (text === undefined) throw new Error('This file is not text.');
      return made(text, about.saveAs(name));
    },
  };
}

/** By the text of a scene, because a card is drawn again with every change of the app. */
const pictured = new Map<string, { state: string; html: string }>();
function scenePage(scene: Scene, at: number, key: string): string {
  const page = scene.pages[at]!;
  const { images, state } = pagePictures(page);
  const known = key ? pictured.get(key) : undefined;
  if (known?.state === state) return known.html;
  const svg = pageSvg(page, { theme: scene.theme, measure: measureText, images });
  const html = `<div class="paper scene-card" inert aria-hidden="true">${svg}</div>`;
  if (key) {
    if (pictured.size >= 60) pictured.delete(pictured.keys().next().value!);
    pictured.set(key, { state, html });
  }
  return html;
}

function scene(
  id: 'slides' | 'canvas',
  ending: string,
  endings: readonly string[],
  about: Pick<Kind, 'name' | 'about' | 'icon'>,
): Kind {
  const made = (value: Scene, leftOut?: string[]): Made => {
    const text = stringifyScene(value);
    return {
      data: new TextEncoder().encode(text),
      text,
      ending,
      ...(leftOut?.length ? { leftOut } : {}),
    };
  };
  return {
    id,
    ...about,
    endings,
    cards: [ending],
    saveAs: () => ending,
    styles: './scene.css',
    outside: 'Show in folder',
    hides: false,
    readsFile: true,
    async blank() {
      return made(blankScene(id));
    },
    async open(context) {
      const { SceneWriter } = await import('./scene-writer.js');
      return (data) => new SceneWriter(data, context);
    },
    async import(data, name, { addImage }) {
      if (fileKind(name) !== 'pptx') return made(parseScene(utf8(data)));
      const { importPptx } = await import('./scene/pptx-import.js');
      const { scene: read, leftOut } = await importPptx(data, addImage);
      return made(read, leftOut);
    },
    preview(text) {
      try {
        return scenePage(parseScene(text), 0, text);
      } catch {
        return paper('');
      }
    },
    growing(content) {
      const found = writtenScene(id, content, measureText);
      return found ? scenePage(found.scene, found.scene.pages.length - 1, '') : paper('');
    },
    read(text) {
      try {
        return sceneWords(parseScene(text));
      } catch {
        return '';
      }
    },
    instruction: (title) => sceneInstruction(title, id),
  };
}

export const kinds: readonly Kind[] = [
  {
    id: 'document',
    name: 'Document',
    about: 'Letters, contracts and reports, like in Word',
    icon: 'documents',
    endings: ['docx'],
    cards: ['docx'],
    saveAs: () => 'docx',
    styles: './writer.css',
    outside: 'Open in Word',
    hides: true,
    async blank() {
      const { wordFrom } = await import('./writer.js');
      return { data: await wordFrom('', navigator.language), text: '', ending: 'docx' };
    },
    async open({ author, language, changed, moved }) {
      const { Writer } = await import('./writer.js');
      return (data) => new Writer(data, { author, language }, { changed, moved });
    },
    async import(data) {
      const { readWord } = await import('./writer.js');
      return { data, text: await readWord(data), ending: 'docx' };
    },
    preview: (text) => paper(long(text)),
    read: same,
    instruction: editInstruction,
  },
  {
    id: 'sheet',
    name: 'Spreadsheet',
    about: 'Tables and formulas, like in Excel',
    icon: 'table',
    endings: ['xlsx', 'csv'],
    cards: ['xlsx', 'csv'],
    saveAs: () => 'xlsx',
    styles: './sheet.css',
    outside: 'Open in Excel',
    hides: true,
    async blank() {
      const { blankWorkbook } = await import('./sheet.js');
      return { data: blankWorkbook(), text: '', ending: 'xlsx' };
    },
    async open({ name, changed, moved, failed }) {
      const [{ SheetWriter }, { decodeText }] = await Promise.all([
        import('./sheet.js'),
        import('./files.js'),
      ]);
      return (data) =>
        new SheetWriter(
          data,
          fileKind(name) === 'csv' ? (decodeText(data, true) ?? '') : undefined,
          { changed, moved, failed },
        );
    },
    // It is kept as it came, once it is known to open.
    async import(data, name, { failed }) {
      return { data, text: await sheetText(data, name, failed), ending: fileKind(name)! };
    },
    preview: miniSheet,
    read: same,
    instruction: sheetInstruction,
  },
  scene('slides', 'maxslides', ['maxslides', 'pptx'], {
    name: 'Presentation',
    about: 'Slides to show in full screen',
    icon: 'play',
  }),
  scene('canvas', 'maxcanvas', ['maxcanvas'], {
    name: 'Canvas',
    about: 'A free board for layouts and sketches',
    icon: 'image',
  }),
  {
    ...textFile(true, {
      id: 'web',
      name: 'Web page',
      about: 'HTML with a live preview',
      icon: 'browser',
      endings: ['html'],
      cards: ['html'],
      saveAs: () => 'html',
      outside: 'Show in folder',
    }),
    preview: webCard,
    read: webText,
    instruction: (title) => lineInstruction(title, 'HTML'),
  },
  {
    ...textFile(false, {
      id: 'text',
      name: 'Text',
      about: 'Notes and pages in Markdown',
      icon: 'note',
      endings: ['md', 'txt'],
      cards: ['md'],
      saveAs: (name) => (fileKind(name) === 'txt' ? 'txt' : 'md'),
      outside: 'Open in another app',
    }),
    preview: (text) => paper(long(text)),
    read: same,
    instruction: (title) => lineInstruction(title, 'Markdown'),
  },
];

export const kindById = (id: string): Kind => kinds.find((kind) => kind.id === id) ?? kinds[0]!;

const endingOf = (name: string): string => fileKind(name) ?? '';
export const kindOf = (name: string): Kind | undefined =>
  kinds.find((kind) => kind.endings.includes(endingOf(name)));
/** The kind of a file in a conversation that opens in the editor. */
export const cardKind = (name: string): Kind | undefined =>
  kinds.find((kind) => kind.cards.includes(endingOf(name)));
export const titleOfFile = (name: string): string =>
  kindOf(name) ? name.replace(/\.[^.]+$/, '') : name;
