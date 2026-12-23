/** What the app asks about models on this computer, answered beside the local control service. */
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { JsonObject } from '../integrations/contracts.js';
import { ApiError } from '../integrations/errors.js';
import type { LocalModels } from './local-models.js';
import type { LocalOllama } from './local-ollama.js';
import type { Privacy } from './privacy.js';

const prefix = '/v1/local/';
const mostBytes = 1024 * 1024;

export interface LocalServices {
  models: LocalModels;
  ollama: LocalOllama;
  privacy: Privacy;
}

async function body(request: IncomingMessage): Promise<JsonObject> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > mostBytes) throw new ApiError(413, 'Request is too large.');
    chunks.push(chunk as Buffer);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as JsonObject;
  } catch {
    // Said below.
  }
  throw new ApiError(400, 'Expected an object.');
}

async function answer(request: IncomingMessage, services: LocalServices): Promise<object> {
  const { models, ollama, privacy } = services;
  const path = (request.url ?? '').slice(prefix.length);
  if (request.method === 'GET' && path === 'models')
    return { models: await models.list(), ollama: await ollama.state() };
  if (request.method !== 'POST') throw new ApiError(404, 'Unknown local endpoint.');
  if (path === 'privacy') return privacy.find(await body(request));
  const id = /^models\/([a-z0-9-]{1,40})$/.exec(path)?.[1];
  if (id) {
    const { action } = await body(request);
    if (action === 'download') await models.download(id);
    else if (action === 'pause') await models.pause(id);
    else if (action === 'remove') await models.remove(id);
    else throw new ApiError(400, 'Unknown action.');
    return {};
  }
  if (path === 'ollama') {
    const { action, model } = await body(request);
    if (action === 'pull') await ollama.pull(model);
    else if (action === 'stop') ollama.stop();
    else if (action === 'remove') await ollama.remove(model);
    else throw new ApiError(400, 'Unknown action.');
    return {};
  }
  throw new ApiError(404, 'Unknown local endpoint.');
}

/**
 * Takes the paths under /v1/local/ before the control service sees them, with the same rules:
 * a native client of this computer that holds the control token.
 */
export function serveLocal(server: Server, token: string, services: LocalServices): void {
  const rest = server.listeners('request') as ((
    request: IncomingMessage,
    response: ServerResponse,
  ) => void)[];
  server.removeAllListeners('request');
  const expected = Buffer.from(`Bearer ${token}`);
  server.on('request', (request: IncomingMessage, response: ServerResponse) => {
    if (!request.url?.startsWith(prefix))
      return rest.forEach((handle) => handle(request, response));
    const send = (status: number, value: object) => {
      response.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(JSON.stringify(value));
    };
    const given = Buffer.from(request.headers.authorization ?? '');
    if (
      request.headers.origin ||
      !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(request.headers.host ?? '')
    )
      return send(403, { error: 'Control endpoints accept local native clients only.' });
    if (given.length !== expected.length || !timingSafeEqual(given, expected))
      return send(401, { error: 'Local authorization required.' });
    answer(request, services).then(
      (value) => send(200, value),
      (error: unknown) =>
        error instanceof ApiError
          ? send(error.status, { error: error.message })
          : send(500, { error: 'Could not do that on this computer.' }),
    );
  });
}
