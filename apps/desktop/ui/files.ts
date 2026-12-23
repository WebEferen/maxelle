import {
  diffCount,
  diffLines,
  fileKind,
  fileLimits,
  fileName,
  fileTypes,
  isPicture,
  type DiffLine,
  type FileKind,
  type MessageFile,
  type WrittenFile,
} from '@maxelle/core';
import type { Reading } from './documents.js';
import { fileBody } from './views/file-card.js';

type Request = (
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: Record<string, unknown>,
) => Promise<unknown>;
interface Host {
  request: Request;
  changed(): void;
  failed(error: unknown): void;
}
export interface Attached {
  key: string;
  name: string;
  state: 'reading' | 'ready' | 'failed';
  problem: string;
  file?: MessageFile;
  /** Added here and not sent yet, so taking it away deletes it. */
  own: boolean;
}
export interface Look {
  thumb: string;
  text: string;
  missing?: boolean;
}
const route = (id: string) => '/v1/files/' + id;
const nothing: Reading = { text: '', thumb: '', pictures: [] };

export function base64(data: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^[^,]*,/, ''));
    reader.onerror = () => reject(new Error('This file could not be read.'));
    reader.readAsDataURL(data);
  });
}
export const fromBase64 = (value: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(value), (letter) => letter.charCodeAt(0));

async function readPicture(data: Blob, kind: FileKind): Promise<Reading> {
  const image = new Image();
  image.src = `data:${fileTypes[kind]};base64,${await base64(data)}`;
  try {
    await image.decode();
  } catch {
    throw new Error('This picture could not be read.');
  }
  const shrink = (most: number, quality: number) => {
    const scale = Math.min(1, most / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ink = canvas.getContext('2d');
    if (!ink) throw new Error('This picture could not be read.');
    ink.fillStyle = '#fff';
    ink.fillRect(0, 0, canvas.width, canvas.height);
    ink.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', quality).replace(/^[^,]*,/, '');
  };
  return { text: '', thumb: shrink(640, 0.82), pictures: [shrink(1568, 0.86)] };
}

/** Text in the encodings people meet. Undefined for anything that is not text. */
export function decodeText(data: Uint8Array, known: boolean): string | undefined {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data);
  if (data.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    // Older spreadsheets here still save Central European files this way.
    return known ? new TextDecoder('windows-1250').decode(data) : undefined;
  }
}

async function readAny(name: string, data: Blob): Promise<{ name: string; reading: Reading }> {
  const kind = fileKind(name);
  if (kind && isPicture(name)) return { name, reading: await readPicture(data, kind) };
  const bytes = new Uint8Array(await data.arrayBuffer());
  if (kind === 'pdf')
    return { name, reading: await (await import('./documents.js')).readPdf(bytes) };
  if (kind === 'docx' || kind === 'xlsx' || kind === 'pptx') {
    const { readOffice } = await import('./documents.js');
    try {
      return { name, reading: { ...nothing, text: readOffice(bytes, kind) } };
    } catch {
      throw new Error('This document could not be read.');
    }
  }
  const text = decodeText(bytes, kind !== undefined);
  if (text === undefined)
    throw new Error('Maxelle reads pictures, PDF, Word, Excel, PowerPoint and text files.');
  // Kept as text, so opening it can never run it.
  return { name: kind ? name : name + '.txt', reading: { ...nothing, text } };
}

const stamp = () => new Date().toTimeString().slice(0, 8).replaceAll(':', '.');
/** Files on the clipboard. Text copied from a document comes with a picture of itself, which stays out. */
export function pastedFiles(data: DataTransfer | null): File[] {
  if (!data?.files.length) return [];
  if (data.types.includes('text/html') && data.getData('text/plain').trim()) return [];
  return [...data.files].map((file) =>
    file.name === 'image.png'
      ? new File([file], `Pasted picture ${stamp()}.png`, { type: file.type })
      : file,
  );
}

/** Files waiting in message boxes and the ones already in conversations. */
export class FileShelf {
  readonly #host: Host;
  readonly #trays = new Map<string, Attached[]>();
  readonly #work = new Map<string, Promise<void>>();
  readonly #looks = new Map<string, Look | 'loading'>();
  #free: (() => void) | undefined;
  #next = 0;
  constructor(host: Host) {
    this.#host = host;
  }

  tray(box: string): readonly Attached[] {
    return this.#trays.get(box) ?? [];
  }

  add(box: string, files: readonly File[]): void {
    const tray = [...this.tray(box)];
    const room = fileLimits.perMessage - tray.length;
    if (files.length > room)
      this.#host.failed(new Error(`A message can hold up to ${fileLimits.perMessage} files.`));
    for (const source of files.slice(0, Math.max(0, room))) {
      const item: Attached = {
        key: String(++this.#next),
        name: fileName(source.name) || 'File',
        state: 'reading',
        problem: '',
        own: true,
      };
      tray.push(item);
      this.#work.set(item.key, this.#take(item, source));
    }
    this.#trays.set(box, tray);
    this.#host.changed();
  }

  /** A file from a conversation, used once more. */
  reuse(box: string, file: MessageFile): void {
    const tray = this.tray(box);
    if (tray.some((item) => item.file?.id === file.id) || tray.length >= fileLimits.perMessage)
      return;
    const item = { key: String(++this.#next), name: file.name, problem: '', file };
    this.#trays.set(box, [...tray, { ...item, state: 'ready', own: false }]);
    this.#host.changed();
  }

  async #take(item: Attached, source: File): Promise<void> {
    try {
      if (source.size > fileLimits.bytes) throw new Error('Files can have up to 20 MB.');
      const { name, reading } = await readAny(item.name, source);
      const file = await this.#save(name, await base64(source), reading);
      item.file = file;
      item.name = file.name;
      item.state = 'ready';
    } catch (error) {
      item.state = 'failed';
      item.problem = error instanceof Error ? error.message : String(error);
    }
    this.#host.changed();
  }

  async #save(name: string, data: string, reading: Reading): Promise<MessageFile> {
    const saved = await this.#host.request('POST', '/v1/files', { name, data, ...reading });
    const { id, name: kept, size } = saved as MessageFile;
    this.#looks.set(id, { thumb: reading.thumb, text: reading.text });
    return { id, name: kept, size };
  }

  /** Waits until everything in the box is read. A file that failed stops the message. */
  async ready(box: string): Promise<MessageFile[]> {
    await Promise.all(this.tray(box).map((item) => this.#work.get(item.key)));
    const tray = this.tray(box);
    const failed = tray.find((item) => item.state === 'failed');
    if (failed) throw new Error(`Take “${failed.name}” out first. ${failed.problem}`);
    return tray.flatMap((item) => item.file ?? []);
  }
  sent(box: string): void {
    for (const item of this.tray(box)) this.#work.delete(item.key);
    this.#trays.delete(box);
  }
  takeOut(box: string, key: string): void {
    const item = this.tray(box).find((entry) => entry.key === key);
    this.#trays.set(
      box,
      this.tray(box).filter((entry) => entry !== item),
    );
    if (item?.own)
      void this.#work.get(key)?.then(() => {
        if (item.file) this.remove([item.file.id]);
      });
    this.#work.delete(key);
    this.#host.changed();
  }

  /** The small picture and the text of a file. Asked for once, drawn when it comes. */
  look(id: string): Look | undefined {
    const known = this.#looks.get(id);
    if (known) return known === 'loading' ? undefined : known;
    this.#looks.set(id, 'loading');
    this.#host
      .request('GET', route(id) + '/look')
      .then((value) => this.#looks.set(id, value as Look))
      .catch(() => this.#looks.set(id, { thumb: '', text: '', missing: true }))
      .finally(() => this.#host.changed());
    return undefined;
  }

  /** Turns what an agent wrote into a file. */
  async create(written: WrittenFile, earlier?: MessageFile): Promise<MessageFile> {
    const before = earlier && (await this.#text(earlier.id));
    const file = await this.#make(written);
    if (!earlier || before === undefined) return file;
    const { added, removed } = diffCount(diffLines(before, written.content));
    return { ...file, change: { from: earlier.id, added, removed } };
  }
  text = (id: string): Promise<string | undefined> => this.#text(id);
  /** Undefined when the file is on another computer or gone. */
  async #text(id: string): Promise<string | undefined> {
    const known = this.#looks.get(id);
    const look =
      known && known !== 'loading'
        ? known
        : ((await this.#host.request('GET', route(id) + '/look').catch(() => ({
            missing: true,
          }))) as Look);
    return look.missing ? undefined : look.text;
  }
  /** What is different from the version before. */
  async changes({ id, change }: MessageFile): Promise<DiffLine[] | undefined> {
    const [before, after] = await Promise.all([this.#text(change?.from ?? ''), this.#text(id)]);
    return before === undefined || after === undefined ? undefined : diffLines(before, after);
  }

  /** Keeps a document from the editor. */
  async keep(name: string, data: Uint8Array, text: string): Promise<MessageFile> {
    return this.#save(name, await base64(new Blob([data as BlobPart])), { ...nothing, text });
  }
  /** Keeps what Export made, which may be of a kind nothing else makes. */
  async keepExport(name: string, data: Uint8Array): Promise<string> {
    const saved = await this.#host.request('POST', '/v1/files', {
      name,
      data: await base64(new Blob([data as BlobPart])),
      export: true,
    });
    return (saved as MessageFile).id;
  }
  async bytes(id: string): Promise<Uint8Array> {
    const { data } = (await this.#host.request('GET', route(id))) as { data: string };
    return fromBase64(data);
  }

  async #make({ name, content }: WrittenFile): Promise<MessageFile> {
    if (fileKind(name) === 'docx') {
      const { wordFrom } = await import('./writer.js');
      return this.keep(name, await wordFrom(content, navigator.language), content);
    }
    if (fileKind(name) === 'pdf') {
      const { makePdf, readPdf } = await import('./documents.js');
      const pdf = await makePdf(content, name.replace(/\.pdf$/i, ''));
      const { thumb } = await readPdf(pdf);
      // The source, so an agent can change the document later.
      return this.#save(name, await base64(new Blob([pdf as BlobPart])), {
        ...nothing,
        thumb,
        text: content,
      });
    }
    // Excel needs the mark to read letters outside English.
    const mark = fileKind(name) === 'csv' ? '\ufeff' : '';
    return this.#save(name, await base64(new Blob([mark + content])), {
      ...nothing,
      text: content,
    });
  }

  show = (id: string, how: 'open' | 'reveal') =>
    this.#host.request('POST', `${route(id)}/${how}`, {});

  remove(ids: readonly string[]): void {
    for (const id of ids) {
      this.#looks.delete(id);
      // Nothing points to it any more, so a failure only leaves it on the disk.
      this.#host.request('DELETE', route(id)).catch(() => {});
    }
  }

  /** Fills the open window with the file. */
  async fill(file: MessageFile, host: HTMLElement): Promise<void> {
    this.closed();
    const { data } = (await this.#host.request('GET', route(file.id))) as { data: string };
    if (!host.isConnected) return;
    if (fileKind(file.name) !== 'pdf') {
      const text = this.look(file.id)?.text ?? '';
      host.innerHTML = fileBody(file, data, text);
      return;
    }
    const { showPdf } = await import('./documents.js');
    host.replaceChildren();
    const free = await showPdf(fromBase64(data), host);
    if (host.isConnected) this.#free = free;
    else free();
  }
  closed(): void {
    this.#free?.();
    this.#free = undefined;
  }
}
