import { DatabaseSync } from 'node:sqlite';
import {
  mkdirSync,
  chmodSync,
  openSync,
  readFileSync,
  writeFileSync,
  closeSync,
  unlinkSync,
  linkSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomBytes, randomUUID, createHmac, createHash } from 'node:crypto';
import { ApiError, checkUrl } from './catalog.js';

function loadControlToken(dir) {
  const path = join(dir, 'control-token');
  const ready = `${path}.${randomUUID()}.tmp`;
  // Publish complete bytes before another process can observe the token.
  const fd = openSync(ready, 'wx', 0o600);
  try {
    writeFileSync(fd, randomBytes(32).toString('hex'));
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(ready, path);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  } finally {
    unlinkSync(ready);
  }
  chmodSync(path, 0o600);
  const token = readFileSync(path, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('Invalid local control-token file.');
  return token;
}

export function openStore(dir, registry) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const controlToken = loadControlToken(dir);
  const dbPath = join(dir, 'integrations.sqlite3');
  const db = new DatabaseSync(dbPath);
  chmodSync(dbPath, 0o600);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, provider TEXT NOT NULL, url TEXT NOT NULL, nonce TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS inbox(seq INTEGER PRIMARY KEY, sourceId TEXT NOT NULL, deliveryId TEXT NOT NULL, digest TEXT NOT NULL, summary TEXT NOT NULL, receivedAt TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS receipts(sourceId TEXT NOT NULL, deliveryId TEXT NOT NULL, digest TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(sourceId,deliveryId), UNIQUE(sourceId,digest));
    CREATE INDEX IF NOT EXISTS receipts_created ON receipts(created);`);
  const tokens = new Map();
  function get(id) {
    const source = db.prepare('SELECT * FROM sources WHERE id=?').get(id);
    if (!source) throw new ApiError(404, 'Integration does not exist.');
    return source;
  }
  function present(source) {
    const { id, name, kind, provider, url } = source;
    return {
      id,
      name,
      kind,
      provider,
      url,
      hasToken: tokens.has(id),
      webhookPath: kind !== 'mcp' ? `/hooks/${id}` : null,
    };
  }
  function signingSecret(source) {
    return createHmac('sha256', controlToken)
      .update(`jinx:webhook:v1:${source.id}:${source.nonce}`)
      .digest('base64url');
  }
  function install(input) {
    const { id, kind, token } = input;
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(id))
      throw new ApiError(400, 'Invalid integration ID.');
    const preset = registry.get(input.provider);
    const provider = preset?.id ?? (kind === 'github-webhook' ? 'github-webhook' : 'custom');
    if (
      (!preset && input.provider && input.provider !== 'custom') ||
      !['mcp', 'github-webhook', 'webhook'].includes(kind) ||
      (!preset && kind === 'webhook') ||
      (preset && preset.kind !== kind)
    )
      throw new ApiError(400, 'Unsupported integration provider or kind.');
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (typeof name !== 'string' || !name || name.length > 100)
      throw new ApiError(400, 'Enter an integration name of up to 100 characters.');
    const url = kind === 'mcp' ? checkUrl(preset?.url || input.url) : '';
    if (preset?.url && input.url && input.url !== preset.url)
      throw new ApiError(400, 'The preset endpoint cannot be changed.');
    if (
      token !== undefined &&
      (typeof token !== 'string' || token.length > 4096 || /[\s\x00-\x1f\x7f]/.test(token))
    )
      throw new ApiError(400, 'Invalid bearer token.');
    const previous = db.prepare('SELECT * FROM sources WHERE id=?').get(id);
    if (!previous && db.prepare('SELECT count(*) AS n FROM sources').get().n >= 100)
      throw new ApiError(409, 'Integration limit reached.');
    if (previous && (previous.kind !== kind || previous.provider !== provider || previous.url !== url))
      throw new ApiError(409, 'Choose a new ID for a different endpoint.');
    const nonce = previous?.nonce ?? randomBytes(24).toString('hex');
    db.prepare(
      'INSERT INTO sources VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name',
    ).run(id, name, kind, provider, url, nonce);
    if (kind === 'mcp' && token !== undefined) {
      if (token) tokens.set(id, token);
      else tokens.delete(id);
    }
    const source = get(id);
    return {
      integration: present(source),
      ...(!previous && kind !== 'mcp' ? { webhookSecret: signingSecret(source) } : {}),
    };
  }
  function remove(id) {
    get(id);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [table, column] of [
        ['sources', 'id'],
        ['receipts', 'sourceId'],
        ['inbox', 'sourceId'],
      ])
        db.prepare(`DELETE FROM ${table} WHERE ${column}=?`).run(id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    tokens.delete(id);
  }
  function receive(source, deliveryId, raw, details) {
    const digest = createHash('sha256').update(raw).digest('hex');
    const now = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM receipts WHERE created < ?').run(now - 30 * 86400000);
      // Entire signed body also has a receipt because delivery ID is a transport header.
      const accepted = db
        .prepare('INSERT OR IGNORE INTO receipts VALUES (?,?,?,?)')
        .run(source.id, deliveryId, digest, now).changes;
      if (accepted) {
        db.prepare(
          'INSERT INTO inbox(sourceId,deliveryId,digest,summary,receivedAt,payload) VALUES(?,?,?,?,?,?)',
        ).run(
          source.id,
          deliveryId,
          digest,
          details.summary,
          new Date(now).toISOString(),
          JSON.stringify(details),
        );
        db.exec(
          'DELETE FROM inbox WHERE seq <= (SELECT seq FROM inbox ORDER BY seq DESC LIMIT 1 OFFSET 500); DELETE FROM receipts WHERE rowid <= (SELECT rowid FROM receipts ORDER BY rowid DESC LIMIT 1 OFFSET 50000);',
        );
      }
      db.exec('COMMIT');
      return !!accepted;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function inbox() {
    return db
      .prepare('SELECT sourceId,deliveryId,receivedAt,payload FROM inbox ORDER BY seq DESC LIMIT 500')
      .all()
      .map((row) => ({
        id: `${row.sourceId}:${row.deliveryId}`,
        sourceId: row.sourceId,
        deliveryId: row.deliveryId,
        receivedAt: row.receivedAt,
        ...JSON.parse(row.payload),
      }));
  }
  return {
    controlToken,
    get,
    signingSecret,
    install,
    remove,
    receive,
    inbox,
    token: (id) => tokens.get(id),
    list: () => db.prepare('SELECT * FROM sources ORDER BY rowid').all().map(present),
    close: () => db.close(),
  };
}
