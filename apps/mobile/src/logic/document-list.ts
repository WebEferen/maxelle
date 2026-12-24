import type { Agent } from '@maxelle/core';
import type { RemoteDocument } from '../../../../packages/sync/documents.js';
import { documentKind } from './office.js';

export function whenText(at: string, now = new Date()): string {
  const made = new Date(at);
  if (Number.isNaN(made.getTime())) return '';
  const day = (date: Date) => date.toDateString();
  const time = made.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (day(made) === day(now)) return `Today ${time}`;
  if (day(made) === day(new Date(now.getTime() - 86_400_000))) return `Yesterday ${time}`;
  return made.toLocaleDateString('en-US', {
    day: 'numeric',
    month: 'short',
    ...(made.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** Kind, when and by whom. What an older version did not say is left out. */
export function aboutText(
  document: Pick<RemoteDocument, 'name' | 'at' | 'by'>,
  agents: readonly Agent[],
  now = new Date(),
): string {
  const who =
    document.by === '' ? 'You' : (agents.find(({ id }) => id === document.by)?.name ?? '');
  return [documentKind(document.name), document.at ? whenText(document.at, now) : '', who]
    .filter(Boolean)
    .join(' · ');
}

/** Newest first, narrowed to what every searched word is found in. */
export function listed<T extends Pick<RemoteDocument, 'title' | 'name' | 'at' | 'by'>>(
  documents: readonly T[],
  agents: readonly Agent[],
  search: string,
  now = new Date(),
): T[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return documents
    .filter((document) => {
      const said = `${document.title} ${aboutText(document, agents, now)}`.toLowerCase();
      return words.every((word) => said.includes(word));
    })
    .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '') || a.title.localeCompare(b.title));
}
