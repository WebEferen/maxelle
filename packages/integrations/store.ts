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
import { openVault } from './vault.js';
import { commandOf } from './local.js';

import {
  isObject,
  isConnectorKind,
  type JsonObject,
  type ConnectorRegistry,
  type IntegrationStore,
  type IntegrationRecord,
  type InstalledIntegration,
  type InboxEvent,
  type EventDetails,
  type InstallResult,
  type Program,
} from './contracts.js';

function decodeSource(row: unknown): IntegrationRecord {
  if (!isObject(row)) throw new Error('Invalid stored integration.');
  const { id, name, kind, provider, url, nonce } = row;
  if (
    typeof id !== 'string' ||
    typeof name !== 'string' ||
    !isConnectorKind(kind) ||
    typeof provider !== 'string' ||
    typeof url !== 'string' ||
    typeof nonce !== 'string'
  )
    throw new Error('Invalid stored integration.');
  return { id, name, kind, provider, url, nonce };
}

function decodeEvent(row: unknown): InboxEvent {
  if (!isObject(row)) throw new Error('Invalid stored event.');
  const { sourceId, deliveryId, receivedAt, payload } = row;
  if (
    typeof sourceId !== 'string' ||
    typeof deliveryId !== 'string' ||
    typeof receivedAt !== 'string' ||
    typeof payload !== 'string'
  )
    throw new Error('Invalid stored event.');
  const details: unknown = JSON.parse(payload);
  if (
    !isObject(details) ||
    typeof details.type !== 'string' ||
    typeof details.summary !== 'string' ||
    typeof details.action !== 'string' ||
    typeof details.repository !== 'string'
  )
    throw new Error('Invalid stored event payload.');
  return {
    id: `${sourceId}:${deliveryId}`,
    sourceId,
    deliveryId,
    receivedAt,
    type: details.type,
    summary: details.summary,
    action: details.action,
    repository: details.repository,
  };
}

function loadControlToken(dir: string): string {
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
    if (!isObject(error) || error.code !== 'EEXIST') throw error;
  } finally {
    unlinkSync(ready);
  }
  chmodSync(path, 0o600);
  const token = readFileSync(path, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('Invalid local control-token file.');
  return token;
}

export function openStore(
  dir: string,
  registry: ConnectorRegistry,
  vaultKey?: Buffer,
): IntegrationStore {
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
    CREATE TABLE IF NOT EXISTS programs(id TEXT PRIMARY KEY, spec TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS receipts_created ON receipts(created);`);
  const vault = openVault(db, vaultKey);
  function get(id: string): IntegrationRecord {
    const source = db.prepare('SELECT * FROM sources WHERE id=?').get(id);
    if (!source) throw new ApiError(404, 'Integration does not exist.');
    return decodeSource(source);
  }
  function spec(id: string): Program {
    const row = db.prepare('SELECT spec FROM programs WHERE id=?').get(id);
    if (typeof row?.spec !== 'string') throw new ApiError(404, 'Integration does not exist.');
    // Only installProgram writes this column.
    return JSON.parse(row.spec) as Program;
  }
  function program(id: string): { program: Program; settings: Record<string, string> } {
    const found = spec(id);
    const saved = vault.get(id, get(id).url);
    const settings = saved ? (JSON.parse(saved) as Record<string, string>) : {};
    if (found.settings.some((item) => item.required && !settings[item.name]))
      throw new ApiError(
        409,
        'The settings of this program were not kept. Remove it and add it again.',
      );
    return { program: found, settings };
  }
  function installProgram(found: Program, name: string, settings: Record<string, string>) {
    const provider = 'local';
    const url =
      found.registry === 'npm'
        ? `npm:${found.package}@${found.version}`
        : `pypi:${found.package}==${found.version}`;
    const prior = db.prepare('SELECT * FROM sources WHERE provider=? AND url=?').get(provider, url);
    const previous = prior && decodeSource(prior);
    if (!previous && Number(db.prepare('SELECT count(*) AS n FROM sources').get()?.n) >= 100)
      throw new ApiError(409, 'Integration limit reached.');
    const id = previous?.id ?? 'local-' + randomBytes(6).toString('hex');
    const nonce = previous?.nonce ?? randomBytes(24).toString('hex');
    // The description goes first: a listed source without one could not be shown.
    db.prepare(
      'INSERT INTO programs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET spec=excluded.spec',
    ).run(id, JSON.stringify(found));
    db.prepare(
      'INSERT INTO sources VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name',
    ).run(id, name, 'mcp', provider, url, nonce);
    if (Object.keys(settings).length) vault.set(id, url, JSON.stringify(settings));
    else vault.delete(id);
    return { integration: present(get(id)), existed: !!previous };
  }
  function present(source: IntegrationRecord): InstalledIntegration {
    const { id, name, kind, provider, url } = source;
    if (provider === 'local') {
      const found = spec(id);
      return {
        id,
        name,
        kind,
        provider,
        url,
        command: commandOf(found).join(' '),
        repository: found.repository,
        hasToken: false,
        webhookPath: null,
      };
    }
    return {
      id,
      name,
      kind,
      provider,
      url,
      hasToken: vault.get(id, url) !== undefined,
      webhookPath: kind !== 'mcp' ? `/hooks/${id}` : null,
    };
  }
  function signingSecret(source: IntegrationRecord): string {
    return createHmac('sha256', controlToken)
      .update(`maxelle:webhook:v1:${source.id}:${source.nonce}`)
      .digest('base64url');
  }
  function install(input: JsonObject): InstallResult {
    const { id, kind, token } = input;
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(id))
      throw new ApiError(400, 'Invalid integration ID.');
    if (input.provider !== undefined && typeof input.provider !== 'string')
      throw new ApiError(400, 'Unsupported integration provider or kind.');
    const preset = typeof input.provider === 'string' ? registry.get(input.provider) : undefined;
    const provider = preset?.id ?? (kind === 'github-webhook' ? 'github-webhook' : 'custom');
    if (
      (!preset && input.provider && input.provider !== 'custom') ||
      !isConnectorKind(kind) ||
      (!preset && kind === 'webhook') ||
      (preset && preset.kind !== kind)
    )
      throw new ApiError(400, 'Unsupported integration provider or kind.');
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (typeof name !== 'string' || !name || name.length > 100)
      throw new ApiError(400, 'Enter an integration name of up to 100 characters.');
    const onThisMac = preset?.kind === 'mcp' && !!preset.app;
    const url = kind === 'mcp' && !onThisMac ? checkUrl(preset?.url || input.url) : '';
    if (preset?.url && input.url && input.url !== preset.url)
      throw new ApiError(400, 'The preset endpoint cannot be changed.');
    if (
      token !== undefined &&
      (typeof token !== 'string' || token.length > 4096 || /[\s\x00-\x1f\x7f]/.test(token))
    )
      throw new ApiError(400, 'Invalid bearer token.');
    const prior = db.prepare('SELECT * FROM sources WHERE id=?').get(id);
    const previous = prior && decodeSource(prior);
    if (!previous && Number(db.prepare('SELECT count(*) AS n FROM sources').get()?.n) >= 100)
      throw new ApiError(409, 'Integration limit reached.');
    if (
      previous &&
      (previous.kind !== kind || previous.provider !== provider || previous.url !== url)
    )
      throw new ApiError(409, 'Choose a new ID for a different endpoint.');
    const nonce = previous?.nonce ?? randomBytes(24).toString('hex');
    db.prepare(
      'INSERT INTO sources VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name',
    ).run(id, name, kind, provider, url, nonce);
    if (kind === 'mcp' && token !== undefined) {
      if (token) vault.set(id, url, token);
      else vault.delete(id);
    }
    const source = get(id);
    return {
      integration: present(source),
      ...(!previous && kind !== 'mcp' ? { webhookSecret: signingSecret(source) } : {}),
    };
  }
  function remove(id: string): void {
    get(id);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [table, column] of [
        ['sources', 'id'],
        ['programs', 'id'],
        ['receipts', 'sourceId'],
        ['inbox', 'sourceId'],
      ])
        db.prepare(`DELETE FROM ${table} WHERE ${column}=?`).run(id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    vault.delete(id);
  }
  function receive(
    source: IntegrationRecord,
    deliveryId: string,
    raw: Buffer,
    details: EventDetails,
  ): boolean {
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
  function inbox(): InboxEvent[] {
    return db
      .prepare(
        'SELECT sourceId,deliveryId,receivedAt,payload FROM inbox ORDER BY seq DESC LIMIT 500',
      )
      .all()
      .map(decodeEvent);
  }
  return {
    controlToken,
    get,
    signingSecret,
    install,
    installProgram,
    program,
    remove,
    receive,
    inbox,
    vault,
    secret: ({ id, url }) => vault.get(id, url),
    keepSecret: ({ id, url }, value) => {
      // The connection can be removed while the person is still signing in.
      if (get(id).url === url) vault.set(id, url, value);
    },
    list: () =>
      db
        .prepare('SELECT * FROM sources ORDER BY rowid')
        .all()
        .map((row) => present(decodeSource(row))),
    close: () => db.close(),
  };
}
