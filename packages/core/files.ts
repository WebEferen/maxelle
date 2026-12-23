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

const writable = ['docx', 'pdf', 'md', 'html', 'txt', 'csv'];
const mark = '(~{4,}|`{3,})maxelle-file';
const block = new RegExp(`${mark}[ \\t]*([^\\n]*)\\n([\\s\\S]*?)(?:\\n\\1[ \\t]*(?=\\n|$)|$)`, 'g');
const closed = new RegExp(`\\n(?:~{4,}|\`{3,})[ \\t]*$`);

export const fileInstruction = [
  'You can create files in this app: Word documents, PDF, Markdown, web pages, plain text and CSV. When the user asks for a document, a PDF, a report, a table to download or another file, say in one short sentence what you prepared and add a block like this, one for each file:',
  '~~~~maxelle-file Trip plan.pdf',
  '# Trip plan',
  '',
  'The whole content of the file.',
  '~~~~',
  'The first line holds the file name with its ending: .docx, .pdf, .md, .html, .txt or .csv. Use .docx for writing the user may want to keep working on, such as a letter, a contract, an article or a plan: it opens in the editor of the app. Use .md for Markdown the user wants as text, such as notes or a README, which also opens in the editor. Use .html for a web page, one file with its styles, scripts and pictures inside, because its preview loads nothing from the internet. Use .pdf when the user asks for a PDF. For a Word document or a PDF write Markdown: headings, lists, tables, bold and links are laid out by the app. Write the complete content, because the app adds nothing. To change a file, write it again as a whole. Never say that you cannot create or attach files, and do not repeat the content outside the block.',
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

export function decodeFile(value: unknown): MessageFile | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { id, name, size, change } = value as Record<string, unknown>;
  if (!isId(id)) return undefined;
  if (typeof name !== 'string' || !name || fileName(name) !== name || !fileKind(name))
    return undefined;
  if (!isCount(size)) return undefined;
  if (change === undefined) return { id, name, size };
  if (typeof change !== 'object' || change === null) return undefined;
  const { from, added, removed } = change as Record<string, unknown>;
  if (!isId(from) || !isCount(added) || !isCount(removed)) return undefined;
  return { id, name, size, change: { from, added, removed } };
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

const filesOf = (state: Workspace): MessageFile[] => [
  ...state.rooms.flatMap((room) => room.messages.flatMap((message) => message.files ?? [])),
  ...(state.documents ?? []).flatMap(({ versions }) => versions.map(({ file }) => file)),
];
/** Files no message points to any more. */
export function droppedFiles(before: Workspace, after: Workspace): string[] {
  if (before.rooms === after.rooms && before.documents === after.documents) return [];
  const kept = new Set(filesOf(after).map((file) => file.id));
  return [...new Set(filesOf(before).map((file) => file.id))].filter((id) => !kept.has(id));
}

/** What stands for a message that is only files. */
export const messageTitle = ({ text, files }: Pick<Message, 'text' | 'files'>): string =>
  text || (files ?? []).map((file) => file.name).join(', ');
