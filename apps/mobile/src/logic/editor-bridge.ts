/** What the app and the editor page say to each other with postMessage, as JSON. */
export type KindId = 'document' | 'sheet' | 'slides' | 'canvas' | 'web' | 'text';

export interface EditorPicture {
  id: string;
  name: string;
  /** Base64. */
  data: string;
}

export interface EditorOpen {
  type: 'open';
  kind: KindId;
  name: string;
  /** Base64 of the file. Null makes a blank one. */
  data: string | null;
  /** The file is one the person brought, which the kind turns into its own. */
  importing: boolean;
  images: EditorPicture[];
  author: string;
}
export type ToEditor =
  | EditorOpen
  | { type: 'flush' }
  | { type: 'export'; format: string; title: string };

export type FromEditor =
  | { type: 'ready' }
  /** `choices` are the files this document can be exported as. */
  | { type: 'opened'; choices: { id: string; label: string }[] }
  | { type: 'dirty' }
  /** `images` are only the ones added since the last time. */
  | { type: 'saved'; data: string; ending: string; images: EditorPicture[] }
  /** Everything written so far has been sent. */
  | { type: 'flushed' }
  | { type: 'exported'; name: string; data: string }
  | { type: 'export-failed'; message: string }
  | { type: 'failed'; message: string; opening: boolean };
