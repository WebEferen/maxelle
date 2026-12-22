import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ApiError, createConnectorRegistry } from './catalog.js';
export { ApiError };
import { openStore } from './store.js';
import { mcpOperation } from './mcp.js';

function send(res, status, value) {
  if (res.destroyed) return;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(value));
}
function eq(a, b) {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}
function asObject(raw) {
  let value;
  try {
    value = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new ApiError(400, 'Invalid JSON.');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new ApiError(400, 'Expected a JSON object.');
  return value;
}
async function readBody(req, limit) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? ''))
    throw new ApiError(415, 'Use application/json.');
  if (Number(req.headers['content-length'] ?? 0) > limit) throw new ApiError(413, 'Request is too large.');
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw new ApiError(413, 'Request is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

export async function startServer({
  modelReply,
  host = '127.0.0.1',
  port = 47831,
  dataDir = process.env.JINX_INTEGRATIONS_DIR || join(homedir(), '.jinx', 'integrations'),
  createMcpClient,
  connectorManifests,
} = {}) {
  if (!['127.0.0.1', '::1'].includes(host))
    throw new Error('The local control service only binds to loopback.');
  const registry = createConnectorRegistry(connectorManifests);
  const store = openStore(dataDir, registry);
  const server = createServer(
    { maxHeaderSize: 8192, requestTimeout: 12000, headersTimeout: 8000 },
    async (req, res) => {
      const path = req.url ?? '';
      try {
        const ingress = /^\/hooks\/([a-z0-9][a-z0-9_-]{0,62})$/.exec(path);
        if (ingress && req.method === 'POST') {
          const source = store.get(ingress[1]);
          const driver = registry.get(source.provider);
          if (!driver?.verifyAndNormalize || source.kind === 'mcp')
            throw new ApiError(404, 'Webhook does not exist.');
          const raw = await readBody(req, 1024 * 1024);
          const { deliveryId, details } = await driver.verifyAndNormalize({
            raw,
            headers: req.headers,
            signingSecret: store.signingSecret(source),
          });
          if (
            typeof deliveryId !== 'string' ||
            !deliveryId ||
            deliveryId.length > 100 ||
            typeof details?.summary !== 'string' ||
            typeof details.type !== 'string' ||
            JSON.stringify(details).length > 4096
          )
            throw new ApiError(400, 'Invalid normalized event.');
          const accepted = store.receive(source, deliveryId, raw, {
            type: details.type,
            summary: details.summary,
            action: details.action ?? '',
            repository: details.repository ?? '',
          });
          return send(res, accepted ? 202 : 200, { accepted });
        }
        if (
          req.headers.origin ||
          !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(req.headers.host ?? '')
        )
          throw new ApiError(403, 'Control endpoints accept local native clients only.');
        if (!eq(req.headers.authorization ?? '', `Bearer ${store.controlToken}`))
          throw new ApiError(401, 'Local authorization required.');
        if (path === '/v1/integrations' && req.method === 'GET')
          return send(res, 200, { integrations: store.list(), catalog: registry.catalog });
        if (path === '/v1/inbox' && req.method === 'GET') return send(res, 200, { events: store.inbox() });
        if (path === '/v1/integrations' && req.method === 'POST')
          return send(res, 200, store.install(asObject(await readBody(req, 65536))));
        if (path === '/v1/models/reply' && req.method === 'POST') {
          if (typeof modelReply !== 'function')
            throw new ApiError(503, 'The model runtime is not available in this process.');
          const body = asObject(await readBody(req, 196608));
          let result;
          try {
            result = await modelReply(body);
          } catch (error) {
            if (error instanceof ApiError) throw error;
            const status = Number(error?.status);
            throw new ApiError(
              [400, 401, 403, 429, 503, 504].includes(status) ? status : 502,
              'Model request failed. Check the selected model and runtime configuration.',
            );
          }
          if (typeof result?.text !== 'string' || !result.text.trim())
            throw new ApiError(502, 'The model returned an empty reply.');
          return send(res, 200, { text: result.text });
        }
        const route = /^\/v1\/integrations\/([a-z0-9][a-z0-9_-]{0,62})(?:\/(test|tools|call))?$/.exec(path);
        if (!route) throw new ApiError(404, 'Unknown local endpoint.');
        const [, id, operation] = route;
        if (req.method === 'DELETE' && !operation) {
          store.remove(id);
          return send(res, 200, { removed: true });
        }
        if (req.method !== 'POST' || !operation) throw new ApiError(405, 'Unsupported method.');
        const source = store.get(id);
        const body = asObject(await readBody(req, 65536));
        if (source.kind !== 'mcp') {
          if (operation !== 'test') throw new ApiError(400, 'Webhook integrations receive events only.');
          const last = store.inbox().find((event) => event.sourceId === id);
          return send(res, 200, {
            ok: !!last,
            detail: last
              ? `Signed delivery received at ${last.receivedAt}.`
              : 'Waiting for a signed delivery. Configure your HTTPS ingress and send a test event.',
          });
        }
        const manifest = registry.get(source.provider);
        if (source.provider !== 'custom' && !manifest) {
          throw new ApiError(409, 'Restore the connector manifest before using this integration.');
        }
        return send(
          res,
          200,
          await mcpOperation(
            source,
            body.token ?? store.token(id),
            operation,
            body,
            createMcpClient,
            manifest,
          ),
        );
      } catch (error) {
        send(res, error instanceof ApiError ? error.status : 500, {
          error: error instanceof ApiError ? error.message : 'Local runtime error.',
        });
      }
    },
  );
  server.keepAliveTimeout = 4000;
  server.maxRequestsPerSocket = 50;
  server.maxConnections = 64;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    store.close();
    throw error;
  }
  return {
    server,
    address: server.address(),
    close: async () => {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
      store.close();
    },
  };
}
