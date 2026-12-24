/** Runs the document passes of this phone with the scheduler of the desktop. */
import { applyDocumentChanges, canApplyChanges, forgetActs, keptFiles } from '@maxelle/core';
import { DocumentSync } from '../../../desktop/ui/document-sync.js';
import type { Account } from './account.js';
import type { FileStore } from './attachments.js';
import { documentStore, type Hashes } from './document-store.js';
import type { PhoneStore, Storage } from './store.js';

/** Files a pass made. They stay only when the workspace comes to point to them. */
const arrivingKey = 'documents.arriving';

export function documentPasses(host: {
  store: PhoneStore;
  storage: Storage;
  files: FileStore;
  account: Pick<Account, 'documentPass' | 'keepDocuments'>;
  on(): boolean;
  visible(): boolean;
  /** Documents with writing that is not saved yet, which nothing that arrives may replace. */
  writing: ReadonlySet<string>;
  changed(): void;
}): DocumentSync {
  const { store, storage, files, account } = host;
  const parts = new Map<string, Uint8Array<ArrayBuffer>[]>();
  const hashes: Hashes = new Map();
  async function removeUnkept(): Promise<void> {
    const saved = await storage.read(arrivingKey);
    if (saved === null) return;
    const kept = new Set(keptFiles(store.view.workspace));
    files.remove((JSON.parse(saved) as string[]).filter((id) => !kept.has(id)));
    await storage.write({ [arrivingKey]: null });
  }
  return new DocumentSync({
    current: () => store.view.workspace,
    on: () => host.on(),
    visible: () => host.visible(),
    changed: () => host.changed(),
    async run(request) {
      await removeUnkept();
      const made: string[] = [];
      const here = documentStore(
        files,
        request.documents,
        async (file) => {
          made.push(file);
          await storage.write({ [arrivingKey]: JSON.stringify(made) });
        },
        parts,
        hashes,
      );
      const result = await account.documentPass(request, here.store);
      return { ...result, changes: here.changes };
    },
    async keep(ticket, applied) {
      await account.keepDocuments(ticket, applied);
      await removeUnkept();
    },
    async apply(changes, sent) {
      if (changes.some(({ id }) => host.writing.has(id))) return false;
      let applied = false;
      await store.update((workspace) => {
        applied = canApplyChanges(workspace, changes, sent);
        return applied ? applyDocumentChanges(workspace, changes) : workspace;
      });
      return applied;
    },
    async done(acts, sent) {
      await store.update((workspace) => forgetActs(workspace, acts, sent));
    },
  });
}
