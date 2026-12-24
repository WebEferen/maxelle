import {
  documentMark,
  documentsToSync,
  staysBecause,
  type WorkDocument,
  type Workspace,
} from '@maxelle/core';
import { action as btn, escapeText as e } from '../view-helpers.js';
import type { Plan } from '../../../../packages/sync/plan.js';
import type { DocumentProblem, DocumentSyncView } from '../document-sync.js';
import { relativeTime } from '../relative-time.js';

export interface SyncShown {
  plan: Plan;
  signedIn: boolean;
  /** Signed in, but the sync code of this account was not entered here yet. */
  needsCode?: boolean;
  view: DocumentSyncView;
}

/** Whether there is anything to say about syncing on each document. */
export const showsSync = ({ plan, signedIn, view }: SyncShown): boolean =>
  signedIn && (plan !== 'basic' || view.used > 0);

const stayText = {
  chosen: 'Only on this computer',
  original: 'Only on this computer: it has an anonymised copy',
  real: 'Only on this computer: it holds real data',
  unsure: 'Only on this computer: it may hold real data',
} as const;

const problemText: Record<DocumentProblem, string> = {
  plan: 'Not uploaded: needs Premium',
  full: 'Not synced: your synced space is full',
  busy: 'Waiting to sync',
  large: 'Not synced: over 50 MB with its pictures',
  failed: 'Not synced, it will be tried again',
  untrusted: 'Not synced: the synced copy could not be checked',
};

/** One quiet line about a document, or nothing where syncing is not in use. */
export function syncState(state: Workspace, document: WorkDocument, shown: SyncShown): string {
  const why = staysBecause(state, document);
  if (why) return showsSync(shown) || why === 'original' || why === 'real' ? stayText[why] : '';
  if (!showsSync(shown)) return '';
  const problem = shown.view.problems.get(document.id);
  if (problem) return problemText[problem];
  const own = documentsToSync({ ...state, documents: [document] })[0]!;
  return shown.view.synced.get(document.id) === documentMark(own) ? 'Synced' : 'Waiting to sync';
}

/** What the menu of a document offers about where it is kept. */
export function stayItem(state: Workspace, document: WorkDocument, shown: SyncShown) {
  const why = staysBecause(state, document);
  const { id } = document;
  if (why === 'original' || why === 'real')
    return [{ label: 'Why only on this computer', action: 'document-why', id }];
  if (!showsSync(shown)) return [];
  return why
    ? [{ label: 'Sync with my devices', action: 'document-share', id }]
    : [{ label: 'Keep only on this computer', action: 'document-stay', id }];
}

const titled = (state: Workspace, id: string) =>
  [
    ...(state.documents ?? []),
    ...(state.deletedDocuments ?? []).map((entry) => entry.document),
  ].find((document) => document.id === id)?.title ?? 'A document';

const named = (state: Workspace, ids: readonly string[]) =>
  ids
    .slice(0, 5)
    .map((id) => `“${e(titled(state, id))}”`)
    .join(', ') + (ids.length > 5 ? ` and ${ids.length - 5} more` : '');

const counted = (count: number) => `${count} ${count === 1 ? 'document' : 'documents'}`;

const link = (action: string, label: string, id = '') =>
  btn(action, label, { id, className: '', variant: 'ghost' });

const note = (key: string, text: string, actions: string) =>
  `<div class="doc-note" data-key="${key}" role="status"><p>${text}</p><div>${actions}</div></div>`;

/** The line above the documents, and what needs the person. */
export function syncSection(state: Workspace, shown: SyncShown, now: Date): string {
  const { plan, view } = shown;
  if (shown.needsCode && plan !== 'basic')
    return '<p class="doc-sync">Documents stay on this computer until you enter your sync code under Settings, Account and sync.</p>';
  if (!showsSync(shown))
    return `<p class="doc-sync">Documents stay on this computer. ${link('premium', 'Premium syncs them between your devices')}</p>`;
  const status = view.syncing
    ? 'Syncing…'
    : view.error
      ? `Could not sync. ${view.error}`
      : view.last
        ? `Synced ${relativeTime(view.last, now).replace(/^now$/, 'just now')}`
        : 'Waiting to sync';
  const line =
    plan === 'basic'
      ? `<p class="doc-sync"><span>Your plan has ended. Synced documents can still be read, and nothing new is uploaded.</span>${link('premium', 'See Premium')}</p>`
      : `<p class="doc-sync"><span role="status">${e(status)}</span>${link('document-sync-now', 'Sync now')}</p>`;
  const { here, elsewhere } = view.confirm;
  return (
    line +
    (elsewhere.length
      ? note(
          'confirm-elsewhere',
          `${counted(elsewhere.length)} deleted on another device: ${named(state, elsewhere)}. Move to Recently deleted here too?`,
          link('document-remove-yes', 'Delete here too') + link('document-remove-no', 'Keep them'),
        )
      : '') +
    (here.length
      ? note(
          'confirm-here',
          `You deleted ${counted(here.length)} on this computer: ${named(state, here)}. Delete them on your other devices too?`,
          link('document-everywhere-yes', 'Delete everywhere') +
            link('document-everywhere-no', 'Bring them back'),
        )
      : '') +
    view.conflicts
      .map(({ id, copy }) =>
        note(
          'conflict:' + copy,
          `“${e(titled(state, id))}” was changed in two places. Both are kept, and what was here is now “${e(titled(state, copy))}”.`,
          link('document-open', 'Open the other version', id) +
            link('document-open', 'Open what was here', copy) +
            link('document-dismiss', 'Dismiss', copy),
        ),
      )
      .join('') +
    (view.missing.length
      ? note(
          'missing',
          `${counted(view.missing.length)} cannot be found on this computer. Nothing was deleted anywhere.`,
          link('document-fetch', 'Download again'),
        )
      : '')
  );
}
