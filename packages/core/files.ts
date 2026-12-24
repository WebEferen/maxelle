import { layouts } from './scene-layouts.js';
import { themes } from './scene.js';
import type { Message, Workspace } from './types.js';

/**
 * Formats with a preview. Only these ever open in another app, and none of them runs code there:
 * an HTML file is only shown in its folder.
 */
export const fileTypes = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  txt: 'text/plain',
  html: 'text/html',
  md: 'text/markdown',
  csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  maxslides: 'application/json',
  maxcanvas: 'application/json',
} as const;
export type FileKind = keyof typeof fileTypes;
/** Made only by Export. They are kept and shown in their folder, never attached or opened. */
export const exportTypes = ['svg', 'zip'] as const;
export const isExport = (name: string): boolean =>
  exportTypes.some((ending) => name.toLowerCase().endsWith('.' + ending));
export const fileLimits = { bytes: 20 * 1024 * 1024, perMessage: 10, name: 120 } as const;

/** Kept with the message. The file itself stays on the computer it was added on. */
export interface MessageFile {
  id: string;
  name: string;
  size: number;
  /** Set when an agent wrote a new version of a file from the same conversation. */
  change?: FileChange;
}
export interface FileChange {
  /** The version before. */
  from: string;
  added: number;
  removed: number;
}
/** A document an agent wrote. The app turns it into a file. */
export interface WrittenFile {
  name: string;
  content: string;
}

export function fileKind(name: string): FileKind | undefined {
  const ending = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? '';
  return Object.hasOwn(fileTypes, ending) ? (ending as FileKind) : undefined;
}
export const isPicture = (name: string): boolean =>
  fileTypes[fileKind(name) ?? 'txt'].startsWith('image/');

const reserved = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i;
/** A name every system accepts, with the ending kept. Empty when nothing is left of it. */
export function fileName(value: string): string {
  const clean = value
    .normalize('NFC')

    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s-]+/, '')
    .trim();
  const dot = clean.lastIndexOf('.');
  const ending = dot > 0 ? clean.slice(dot) : '';
  const stem = (dot > 0 ? clean.slice(0, dot) : clean)
    .slice(0, fileLimits.name - ending.length)
    .replace(/[\s.]+$/, '');
  if (!stem) return '';
  return (reserved.test(stem) ? stem + '-' : stem) + ending;
}

const writable = ['docx', 'pdf', 'md', 'html', 'txt', 'csv', 'maxslides', 'maxcanvas'];
const mark = '(~{4,}|`{3,})maxelle-file';
const block = new RegExp(`${mark}[ \\t]*([^\\n]*)\\n([\\s\\S]*?)(?:\\n\\1[ \\t]*(?=\\n|$)|$)`, 'g');
const closed = new RegExp(`\\n(?:~{4,}|\`{3,})[ \\t]*$`);

export const fileInstruction = [
  'You can create files in this app: Word documents, PDF, presentations, canvases, Markdown, web pages, plain text and CSV. When the user asks for a document, a PDF, a report, a table to download or another file, say in one short sentence what you prepared and add a block like this, one for each file:',
  '~~~~maxelle-file Trip plan.pdf',
  '# Trip plan',
  '',
  'The whole content of the file.',
  '~~~~',
  'The first line holds the file name with its ending: .docx, .pdf, .md, .html, .txt, .csv, .maxslides or .maxcanvas. Use .docx for writing the user may want to keep working on, such as a letter, a contract, an article or a plan: it opens in the editor of the app. Use .md for Markdown the user wants as text, such as notes or a README, which also opens in the editor. Use .html for a web page, one file with its styles, scripts and pictures inside, because its preview loads nothing from the internet. Use .pdf when the user asks for a PDF. For a Word document or a PDF write Markdown: headings, lists, tables, bold and links are laid out by the app. Write the complete content, because the app adds nothing. To change a file, write it again as a whole. Never say that you cannot create or attach files, and do not repeat the content outside the block.',
  'Use .maxslides for a presentation or slides, and .maxcanvas for a canvas: a board of frames for a poster, a social post or a layout. Their content is not Markdown but a JSON list of operations on an empty one, which already has its first page. One that is open beside the conversation is changed with a maxelle-scene block instead, not written again: writing it again starts from empty and keeps only the pictures you name by their id.',
  '~~~~maxelle-file Spring plan.maxslides',
  '[{"op":"theme","name":"dark"},',
  ' {"op":"layout","page":1,"layout":"title","title":"Spring plan","subtitle":"What we ship"},',
  ' {"op":"add-page","layout":"bullets","title":"Goals","bullets":["Ship in May","Two new markets"],"notes":"Say why May."}]',
  '~~~~',
  `Themes: ${Object.keys(themes).join(', ')}. Layouts: ${Object.keys(layouts).join(', ')}, with the fields title, subtitle, text, bullets, left, right, number (the big figure), rows (lists of cells, the first one the header), and for a chart: chart (bar or line), labels, series [{"name","values"}]. A free item is {"op":"add","page":1,"item":{...}} with "type" text or shape, x, y, width, height, then "text" and "role" (title, heading, body) or "shape" (rect, ellipse, line, arrow) and "fill". Slides are 1280 by 720, a canvas frame is 1440 by 1024.`,
].join('\n');

export interface FileInProgress {
  name: string;
  words: number;
  done: boolean;
  content: string;
}
/** The files a reply is writing right now, before they exist. */
export function filesInProgress(draft: string): FileInProgress[] {
  return Array.from(draft.matchAll(block), ([whole, , title = '', content = '']) => ({
    name: fileName(title.replace(/^(?:name=)?["']?|["']$/g, '')) || 'Document',
    words: content.match(/[\p{L}\p{N}]+/gu)?.length ?? 0,
    done: closed.test(whole),
    content,
  })).slice(0, fileLimits.perMessage);
}

/** Takes the files out of a reply. This goes first, because a document can contain any text. */
export function extractFiles(reply: string): {
  text: string;
  files: WrittenFile[];
  /** The model stopped before the end of a file, so that file is left out. */
  cut: boolean;
} {
  const files: WrittenFile[] = [];
  let cut = false;
  const text = reply.replace(block, (whole, _fence, title: string, content: string) => {
    const given = fileName(title.replace(/^(?:name=)?["']?|["']$/g, ''));
    const ending = fileKind(given);
    const name = ending && writable.includes(ending) ? given : given && given + '.md';
    if (!closed.test(whole)) cut = true;
    else if (name && content.trim() && files.length < fileLimits.perMessage)
      files.push({ name, content });
    return '';
  });
  return { text: files.length || cut ? text.trim() : reply, files, cut };
}

const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value);
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

/*
 * Earlier versions of the app and of the phone refuse a whole workspace that names a kind of file
 * they do not know. What other devices and the disk hold names these kinds as text files, which an
 * earlier version keeps as they are, and reading gives the name back.
 */
const mask = '.maxelle.txt';
const masked = /\.(html|maxslides|maxcanvas)$/i;
export function wireName(name: string): string {
  const ending = masked.exec(name)?.[0];
  if (!ending) return name;
  const stem = name
    .slice(0, -ending.length)
    .slice(0, fileLimits.name - ending.length - mask.length);
  return stem.replace(/[\s.]+$/, '') + ending + mask;
}
export const realName = (name: string): string =>
  name.endsWith(mask) && masked.test(name.slice(0, -mask.length))
    ? name.slice(0, -mask.length)
    : name;

const wireFile = (file: MessageFile): MessageFile =>
  wireName(file.name) === file.name ? file : { ...file, name: wireName(file.name) };
export const wireMessage = <T extends Pick<Message, 'files'>>(message: T): T =>
  message.files ? { ...message, files: message.files.map(wireFile) } : message;
/** The workspace as it is written down or sent. */
export const wireWorkspace = (workspace: Workspace): Workspace => ({
  ...workspace,
  rooms: workspace.rooms.map((room) => ({ ...room, messages: room.messages.map(wireMessage) })),
  ...(workspace.documents
    ? {
        documents: workspace.documents.map((document) => ({
          ...document,
          versions: document.versions.map((version) => ({
            ...version,
            file: wireFile(version.file),
          })),
        })),
      }
    : {}),
});

export function decodeFile(value: unknown): MessageFile | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { id, name, size, change } = value as Record<string, unknown>;
  if (!isId(id)) return undefined;
  const real = typeof name === 'string' ? realName(name) : '';
  if (!real || fileName(real) !== real || !fileKind(real)) return undefined;
  if (!isCount(size)) return undefined;
  if (change === undefined) return { id, name: real, size };
  if (typeof change !== 'object' || change === null) return undefined;
  const { from, added, removed } = change as Record<string, unknown>;
  if (!isId(from) || !isCount(added) || !isCount(removed)) return undefined;
  return { id, name: real, size, change: { from, added, removed } };
}

const comparable = ['md', 'html', 'txt', 'csv'];
/** The newest file with this name, when its text can be compared with what an agent writes. */
export function earlierFile(messages: readonly Message[], name: string): MessageFile | undefined {
  const wanted = name.toLowerCase();
  for (const { role, files } of [...messages].reverse()) {
    const file = files?.findLast((entry) => entry.name.toLowerCase() === wanted);
    // The text kept for a PDF or a Word file is its source only when an agent made it.
    if (file)
      return role === 'assistant' || comparable.includes(fileKind(name) ?? '') ? file : undefined;
  }
  return undefined;
}

const filesOf = (state: Workspace): string[] => [
  ...state.rooms.flatMap((room) =>
    room.messages.flatMap((message) => (message.files ?? []).map(({ id }) => id)),
  ),
  ...[
    ...(state.documents ?? []),
    ...(state.deletedDocuments ?? []).map((entry) => entry.document),
  ].flatMap(({ versions, images = [], exports = [] }) => [
    ...versions.map(({ file }) => file.id),
    ...images,
    ...exports,
  ]),
];
/** Every file the workspace points to. */
export const keptFiles = (state: Workspace): string[] => [...new Set(filesOf(state))];
/** Files no message points to any more. */
export function droppedFiles(before: Workspace, after: Workspace): string[] {
  if (
    before.rooms === after.rooms &&
    before.documents === after.documents &&
    before.deletedDocuments === after.deletedDocuments
  )
    return [];
  const kept = new Set(filesOf(after));
  return [...new Set(filesOf(before))].filter((id) => !kept.has(id));
}

/** What stands for a message that is only files. */
export const messageTitle = ({ text, files }: Pick<Message, 'text' | 'files'>): string =>
  text || (files ?? []).map((file) => file.name).join(', ');
