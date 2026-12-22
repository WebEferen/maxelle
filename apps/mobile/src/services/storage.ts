import { getRandomBytes } from 'expo-crypto';
import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import type { Storage } from '../logic/store';
import { secrets } from './secrets';

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

let cipher = false;
let database: Promise<SQLiteDatabase> | undefined;

async function open(): Promise<SQLiteDatabase> {
  let key = await secrets.get('database');
  if (!key) await secrets.set('database', (key = hex(getRandomBytes(32))));
  const db = await openDatabaseAsync('maxelle.db');
  // Without SQLCipher in the binary, as in Expo Go, this does nothing and does not fail.
  await db.execAsync(`PRAGMA key = "x'${key}'"`);
  cipher = (await db.getAllAsync('PRAGMA cipher_version')).length > 0;
  await db.execAsync('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  return db;
}

const connect = () =>
  (database ??= open().catch((error: unknown) => {
    database = undefined;
    throw error;
  }));

/** One write at a time, because a transaction on this connection cannot hold another. */
let writing: Promise<void> = Promise.resolve();

export const storage: Storage = {
  async read(key) {
    const row = await (
      await connect()
    ).getFirstAsync<{ value: string }>('SELECT value FROM kv WHERE key = ?', key);
    return row?.value ?? null;
  },
  write(entries) {
    const next = writing.then(async () => {
      const db = await connect();
      await db.withTransactionAsync(async () => {
        for (const [key, value] of Object.entries(entries))
          if (value === null) await db.runAsync('DELETE FROM kv WHERE key = ?', key);
          else
            await db.runAsync('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)', key, value);
      });
    });
    writing = next.catch(() => {});
    return next;
  },
};
export const encrypted = () => cipher;
