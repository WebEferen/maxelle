import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

/**
 * Keys and sign-ins the person gave to one connection. A value belongs to the address it was
 * entered for and is never returned by the local API, so a model can only name the connection.
 */
export interface Vault {
  get(id: string, url: string): string | undefined;
  set(id: string, url: string, value: string): void;
  delete(id: string): void;
}

/** The key comes from the system credential store. Without it nothing is written to disk. */
export function openVault(db: DatabaseSync, key?: Buffer): Vault {
  const open = new Map<string, { url: string; value: string }>();
  if (key?.length !== 32)
    return {
      get: (id, url) => (open.get(id)?.url === url ? open.get(id)?.value : undefined),
      set: (id, url, value) => void open.set(id, { url, value }),
      delete: (id) => void open.delete(id),
    };
  db.exec('CREATE TABLE IF NOT EXISTS vault(id TEXT PRIMARY KEY, sealed BLOB NOT NULL)');
  // The address is authenticated with the value, so a row cannot be moved to another connection.
  const scope = (id: string, url: string) => Buffer.from(`${id}\n${url}`);
  return {
    get(id, url) {
      const sealed = db.prepare('SELECT sealed FROM vault WHERE id=?').get(id)?.sealed;
      if (!(sealed instanceof Uint8Array) || sealed.length < 28) return undefined;
      const bytes = Buffer.from(sealed);
      try {
        const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
        cipher.setAAD(scope(id, url));
        cipher.setAuthTag(bytes.subarray(12, 28));
        return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
      } catch {
        return undefined;
      }
    },
    set(id, url, value) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(scope(id, url));
      const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      db.prepare(
        'INSERT INTO vault VALUES (?,?) ON CONFLICT(id) DO UPDATE SET sealed=excluded.sealed',
      ).run(id, Buffer.concat([nonce, cipher.getAuthTag(), body]));
    },
    delete: (id) => void db.prepare('DELETE FROM vault WHERE id=?').run(id),
  };
}
