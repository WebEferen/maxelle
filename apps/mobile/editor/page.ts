/**
 * The editors of the desktop, alone in a page for the phone. It has no network: the build puts
 * every file they ask for inside the page, and the app talks to it with postMessage.
 */
import { button, icon, select } from '@maxelle/design-system';
import { exportChoices, exportDocument } from '../../desktop/ui/document-export.js';
import { kindById, type AnyWriter, type Importing } from '../../desktop/ui/kinds.js';
import type { Tool, Writer } from '../../desktop/ui/writer.js';
import { fromBase64 } from '../src/logic/document-store.js';
import type {
  EditorOpen,
  EditorPicture,
  FromEditor,
  ToEditor,
} from '../src/logic/editor-bridge.js';
import { base64 } from '../src/logic/scene.js';

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(text: string): void };
  }
}

const restMs = 500;
const styles = [
  ['Normal', 'Text'],
  ['Title', 'Title'],
  ['Heading1', 'Heading 1'],
  ['Heading2', 'Heading 2'],
  ['Heading3', 'Heading 3'],
] as const;

const send = (message: FromEditor) => {
  const text = JSON.stringify(message);
  if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(text);
  else window.parent.postMessage(text, '*');
};

/** A file that came inside the page, by the last part of the address it is asked for. */
function embedded(address: string): { name: string; data: string } | undefined {
  const name = decodeURIComponent(address.split(/[?#]/)[0]!.split('/').at(-1)!);
  const held = document.querySelector(`script[data-file="${CSS.escape(name)}"]`);
  return held ? { name, data: held.textContent! } : undefined;
}
const type = (name: string) =>
  name.endsWith('.wasm') ? 'application/wasm' : 'font/' + name.split('.').at(-1);
window.fetch = async (input) => {
  const address = input instanceof Request ? input.url : String(input);
  if (address.startsWith('data:') || address.startsWith('blob:')) throw new TypeError('Not used.');
  const found = embedded(address);
  if (!found) throw new TypeError('This page has no network.');
  return new Response(fromBase64(found.data), {
    headers: { 'Content-Type': type(found.name) },
  });
};
const Face = window.FontFace;
window.FontFace = class extends Face {
  constructor(family: string, source: string | BufferSource, about?: FontFaceDescriptors) {
    const address = typeof source === 'string' ? /^url\("?([^")]+)"?\)$/.exec(source)?.[1] : '';
    const found = address ? embedded(address) : undefined;
    super(family, found ? `url("data:${type(found.name)};base64,${found.data}")` : source, about);
  }
};

const pictures = new Map<string, EditorPicture>();
/** Added here and not yet sent. */
let added: EditorPicture[] = [];

const mime = (name: string) => {
  const ending = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return ending === 'jpg' ? 'image/jpeg' : 'image/' + ending;
};
async function image(id: string): Promise<Blob> {
  const found = pictures.get(id);
  if (!found) throw new Error('A picture of this document is missing.');
  return new Blob([fromBase64(found.data)], { type: mime(found.name) });
}
async function addImage(file: File): Promise<string> {
  const picture = {
    id: crypto.randomUUID(),
    name: file.name || 'Picture.png',
    data: base64(new Uint8Array(await file.arrayBuffer())),
  };
  pictures.set(picture.id, picture);
  added.push(picture);
  return picture.id;
}

let writer: AnyWriter | undefined;
let ending = '';
let dirty = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let saving: Promise<void> = Promise.resolve();

const failed = (error: unknown, opening = false) =>
  send({
    type: 'failed',
    message: error instanceof Error ? error.message : String(error),
    opening,
  });

function saved(data: Uint8Array): void {
  const fresh = added;
  added = [];
  send({ type: 'saved', data: base64(data), ending, images: fresh });
}
/** Writes one after another, so an older save never lands after a newer one. */
function flush(): Promise<void> {
  clearTimeout(timer);
  saving = saving.then(async () => {
    if (!dirty || !writer) return;
    dirty = false;
    try {
      saved(await writer.save());
      // Written while it was saved: the app hears of it again, after what it just got.
      if (dirty) send({ type: 'dirty' });
    } catch (error) {
      dirty = true;
      failed(error);
    }
  });
  return saving;
}
function changed(): void {
  if (!dirty) send({ type: 'dirty' });
  dirty = true;
  clearTimeout(timer);
  timer = setTimeout(() => void flush(), restMs);
}

const tool = (name: Tool | 'zoom', label: string, content: string) =>
  `<button type="button" class="web-tool" data-tool="${name}" aria-label="${label}">${content}</button>`;
const bar = () =>
  `<div class="doc-tools" role="toolbar" aria-label="Formatting">${tool('history.undo', 'Undo', icon('undo'))}${tool('history.redo', 'Redo', icon('redo'))}${select(
    {
      options: styles.map(([value, label]) => ({ value, label })),
      value: 'Normal',
      attrs: { 'aria-label': 'Paragraph style', class: 'doc-style' },
    },
  )}${tool('text.bold', 'Bold', '<b>B</b>')}${tool('text.italic', 'Italic', '<em>I</em>')}${tool('text.underline', 'Underline', '<u>U</u>')}${tool('list.bullet', 'Bulleted list', icon('bullets'))}${tool('list.numbered', 'Numbered list', icon('numbers'))}${tool('table.insert', 'Insert a table', icon('table'))}${button({ label: 'Full size', variant: 'ghost', className: 'doc-zoom', attrs: { 'aria-pressed': 'false' } })}${button({ label: 'Print view', variant: 'ghost', attrs: { 'data-document': 'print', 'aria-pressed': 'false' } })}</div>`;

/** The page is as wide as paper, so it is scaled to the phone until the person asks for more. */
function fit(shown: Writer, full: boolean): void {
  const scale = full ? 1 : Math.min(1, (innerWidth - 16) / shown.width);
  if (!shown.editor.setZoom(scale).ok) shown.editor.setZoomMode('auto');
}
function toolbar(pane: HTMLElement, shown: Writer): () => void {
  pane.querySelector('.doc-pages')!.insertAdjacentHTML('beforebegin', bar());
  const tools = pane.querySelector<HTMLElement>('.doc-tools')!;
  // The words chosen stay chosen when a tool is tapped.
  tools.addEventListener('mousedown', (event) => {
    if (!(event.target instanceof HTMLSelectElement)) event.preventDefault();
  });
  let full = false;
  tools.addEventListener('click', (event) => {
    const found = event.target instanceof Element ? event.target.closest('button') : null;
    if (!found) return;
    if (found.dataset.document) return;
    if (found.dataset.tool) return shown.use(found.dataset.tool as Tool);
    full = !full;
    found.ariaPressed = String(full);
    fit(shown, full);
  });
  tools.querySelector('select')!.addEventListener('change', (event) => {
    shown.setStyle((event.target as HTMLSelectElement).value);
  });
  return () => {
    const { style, on, undo, redo } = shown.state();
    tools.querySelector('select')!.value = style;
    for (const found of tools.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
      const name = found.dataset.tool as Tool;
      if (name === 'history.undo') found.disabled = !undo;
      else if (name === 'history.redo') found.disabled = !redo;
      else if (name !== 'table.insert') found.ariaPressed = String(on.includes(name));
    }
  };
}

let printed = false;
/** Only the screen changes. The file always keeps its own colours. */
function print(on: boolean): void {
  printed = on;
  document.body.toggleAttribute('data-print-view', on);
  writer?.place.classList.toggle('dark', !on);
  if (writer?.kind === 'scene') writer.print(on);
  for (const found of document.querySelectorAll('[data-document="print"]'))
    found.ariaPressed = String(on);
}

async function open(message: EditorOpen): Promise<void> {
  const kind = kindById(message.kind);
  clearTimeout(timer);
  await saving;
  writer?.close();
  writer = undefined;
  dirty = false;
  added = [];
  pictures.clear();
  for (const picture of message.images) pictures.set(picture.id, picture);

  let name = message.name;
  let data: Uint8Array | undefined = message.data === null ? undefined : fromBase64(message.data);
  const fresh = !data || message.importing;
  if (!data) {
    const made = await kind.blank();
    data = made.data;
    ending = made.ending;
  } else if (message.importing) {
    const context: Importing = { failed: (error) => failed(error), addImage };
    const made = await kind.import(data, name, context);
    data = made.data;
    ending = made.ending;
  } else ending = kind.saveAs(name);
  if (fresh) name = `Document.${ending}`;

  const pane = document.querySelector<HTMLElement>('#document-pane')!;
  pane.dataset.kind = kind.id;
  pane.toggleAttribute('data-sheet', kind.id === 'sheet');
  pane.toggleAttribute('data-loading', true);
  pane.innerHTML = '<div class="doc-pages"></div><p class="doc-wait" role="status">Opening…</p>';
  let moved = () => {};
  const make = await kind.open({
    name,
    author: message.author,
    language: navigator.language,
    changed: () => {
      if (writer) changed();
    },
    moved: () => moved(),
    failed: (error) => failed(error),
    image,
    addImage,
  });
  const bytes = data!;
  const next = make(bytes);
  pane.querySelector('.doc-pages')!.append(next.place);
  await next.ready();
  writer = next;
  if (next.kind === 'document') {
    moved = toolbar(pane, next);
    next.place.style.maxWidth = next.width + 'px';
    fit(next, false);
    moved();
  }
  if (next.kind === 'sheet') next.shown();
  print(printed);
  pane.removeAttribute('data-loading');
  // A new document exists from here on, also when nothing is written in it.
  if (fresh) saved(bytes);
  // A brought file is kept as it came. What is written from here on is saved as the desktop does.
  ending = kind.saveAs(name);
  send({ type: 'opened', choices: exportChoices(kind.id, name) });
}

async function exportAs(format: string, title: string): Promise<void> {
  await flush();
  if (!writer) throw new Error('The document is not open yet.');
  const made = await exportDocument(writer, format, { title, ending, image });
  send({ type: 'exported', name: made.name, data: base64(made.data) });
}

let opening: Promise<void> = Promise.resolve();
const heard = new WeakSet<Event>();
function receive(event: Event): void {
  const { data, source } = event as MessageEvent;
  // Only the app speaks to this page, never a frame inside it.
  if (heard.has(event) || (source && source !== window.parent)) return;
  heard.add(event);
  if (typeof data !== 'string') return;
  const message = JSON.parse(data) as ToEditor;
  if (message.type === 'open')
    opening = opening.then(() => open(message)).catch((error) => failed(error, true));
  else if (message.type === 'export')
    void opening
      .then(() => exportAs(message.format, message.title))
      .catch((error: unknown) =>
        send({
          type: 'export-failed',
          message: error instanceof Error ? error.message : String(error),
        }),
      );
  else void opening.then(flush).then(() => send({ type: 'flushed' }));
}
window.addEventListener('message', receive);
document.addEventListener('message', receive);
document.addEventListener('click', ({ target }) => {
  if (target instanceof Element && target.closest('[data-document="print"]')) print(!printed);
});
// A link in a document leads nowhere from here.
document.addEventListener(
  'click',
  (event) => {
    if (event.target instanceof Element && event.target.closest('a[href]')) event.preventDefault();
  },
  true,
);
send({ type: 'ready' });
