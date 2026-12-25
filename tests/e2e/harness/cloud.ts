/**
 * maxelle.ai on this computer: the real sync and document services over a test database, and the
 * sign-in of Supabase as far as the app uses it. Nothing is sent to Google, GitHub or Stripe.
 */
import { connections } from '../../../apps/landing/server/connections.js';
import { documents } from '../../../apps/landing/server/documents.js';
import { world } from '../../../apps/landing/server/documents.testing.js';
import { meeting, meetingHook, type MeetingParts } from '../../../apps/landing/server/meeting.js';
import {
  fakeProvider,
  hookSecret,
  type FakeBot,
} from '../../../apps/landing/server/meeting.testing.js';
import { withMetering } from '../../../apps/landing/server/metering.js';
import { limitsFrom, modelChat, type ModelParts } from '../../../apps/landing/server/models.js';
import {
  worker,
  workerView,
  type WorkerOrder,
  type WorkerParts,
} from '../../../apps/landing/server/worker.js';
import { isWorkerToken, workerOwner } from '../../../apps/landing/server/worker-token.js';
import { cloud } from '../../../packages/sync/cloud.js';
import type { Plan } from '../../../packages/sync/plan.js';
import { removeAccount, ServiceError, synchronizeAccount } from '../../../packages/sync/service.js';
import { leaveHook, tendHooks } from '../../../packages/sync/hooks.js';
import { fakeRealtime, socketServer } from '../../../packages/sync/realtime-testing.js';
import { fakeAuth } from '../../../packages/sync/testing.js';
import { answer, serve } from './serve.js';

export async function fakeCloud() {
  const w = await world();
  const auth = fakeAuth();
  const state = {
    plan: 'premium' as Plan,
    checkouts: [] as object[],
    meetings: false,
    passes: 0,
    /** Of Maxelle voice in calls. None until a test gives some. */
    minutes: undefined as { used: number; included: number } | undefined,
    /** Answers for the AI Gateway. Without it the plan has no models. */
    /** Whether the service offers to work in the cloud, and what it told the program there. */
    works: false,
    order: undefined as WorkerOrder | undefined,
    /** Paths the worker asked for. */
    byWorker: [] as string[],
    gateway: undefined as Pick<ModelParts, 'key' | 'request'> | undefined,
  };
  // One connection serves everybody here, so nobody's transaction may land inside another's.
  const alone = w.parts.database;
  const provider = fakeProvider(() => Date.now());
  const meetings: MeetingParts = {
    recall: provider.recall,
    hook: cloud.origin + '/api/meeting-hook',
    secret: hookSecret,
    database: w.parts.database,
    plan: async () => state.plan,
    open: true,
  };
  const secret = 'w'.repeat(64);
  const works: WorkerParts = {
    kind: 'worker',
    key: secret,
    database: w.parts.database,
    plan: async () => state.plan,
    begin: async (_url, _secret, order) => void (state.order = order),
    boxes: {
      open: async () => 'https://worker.test',
      extend: async () => {},
      alive: async () => true,
      stop: async () => {},
      remove: async () => {},
      forgetPhones: async () => {},
    },
  };
  const origins = { site: cloud.origin, auth: new URL(cloud.auth).origin };
  const storage = new URL(cloud.storage);
  w.parts.plan = async () => state.plan;
  w.parts.store.uploadUrl = async (name) => `${cloud.storage}/${encodeURIComponent(name)}`;
  w.parts.store.downloadUrl = w.parts.store.uploadUrl;

  const realtime = fakeRealtime((token) => {
    const person = auth.userOf(token);
    return person && 'uuid-' + person;
  });
  const sockets = socketServer({ noServer: true });

  const server = await serve(
    async (request, body, response) => {
      // The first part of the path names the service, as `routes` below sets it up.
      const [, service = '', rest = ''] = /^\/(\w+)(\/[^?]*(?:\?.*)?)$/.exec(request.url!) ?? [];
      if (service === 'storage') {
        const name = decodeURIComponent(rest.slice(storage.pathname.length + 1));
        if (request.method !== 'PUT') return response.end(w.store.files.get(name));
        w.store.files.set(name, body);
        return response.end();
      }
      if (service === 'auth') {
        const made = auth.handle(origins.auth + rest, {
          headers: request.headers as Record<string, string>,
          body: body.toString(),
        });
        if (!made) return answer(response, 404);
        return response
          .writeHead(made.status, { 'Content-Type': 'application/json' })
          .end(await made.text());
      }
      const sent = String(request.headers.authorization);
      const path = new URL(rest, origins.site).pathname;
      const byWorker = isWorkerToken(sent);
      if (byWorker) state.byWorker.push(path);
      const user = byWorker
        ? await alone((sql) => workerOwner(sql, secret, sent)).catch(() => undefined)
        : auth.userOf(sent.slice(7));
      if (!user) return answer(response, 401, { error: 'Sign in again.' });
      const input = body.length ? (JSON.parse(body.toString()) as object) : {};
      try {
        if (path === '/api/sync')
          return answer(response, 200, await alone((sql) => synchronizeAccount(sql, user, input)));
        if (path === '/api/documents' && ++state.passes)
          return answer(response, 200, await documents(w.parts, user, input));
        if (path === '/api/models') {
          const left = new AbortController();
          response.on('close', () => left.abort());
          const plan = async () => state.plan;
          const parts = {
            ...state.gateway,
            database: w.parts.database,
            plan,
            limits: limitsFrom({}),
          };
          const reply = await modelChat(parts, user, input, left.signal);
          response.writeHead(reply.status, Object.fromEntries(reply.headers));
          for await (const chunk of reply.body as unknown as AsyncIterable<Uint8Array>)
            response.write(chunk);
          return response.end();
        }
        if (path === '/api/worker') return answer(response, 200, await worker(works, user, input));
        if (path === '/api/connections')
          return answer(
            response,
            200,
            await alone((sql) => connections(sql, user, input, byWorker)),
          );
        if (path === '/api/hooks')
          return answer(response, 200, await alone((sql) => tendHooks(sql, user, input)));
        if (path === '/api/meeting') {
          await w.sql.query('insert into maxelle.people (id) values ($1) on conflict do nothing', [
            user,
          ]);
          return answer(response, 200, await meeting(meetings, user, input));
        }
        if (path === '/api/billing') {
          state.checkouts.push(input);
          return answer(response, 200, { url: 'https://checkout.stripe.com/c/e2e' });
        }
        if (path !== '/api/account') return answer(response, 200, {});
        if (request.method === 'DELETE')
          return answer(response, 200, await alone((sql) => removeAccount(sql, user)));
        const { rows } = await alone((sql) => sql.query('select 1 from maxelle.accounts'));
        answer(response, 200, {
          exists: rows.length > 0,
          id: user,
          plan: state.plan,
          ...(state.works ? { work: await alone((sql) => workerView(sql, secret, user)) } : {}),
          billing: await alone((sql) =>
            withMetering(
              sql,
              user,
              state.plan,
              {
                open: true,
                subscribed: state.plan !== 'basic',
                credits: 0,
                ...(state.meetings ? { meetingBot: true } : {}),
                minutes: state.minutes,
              },
              { modelsKey: !!state.gateway },
            ),
          ),
        });
      } catch (error) {
        if (!(error instanceof ServiceError)) throw error;
        answer(response, error.status, { error: error.message });
      }
    },
    (request, stream, head) => {
      if (!request.url!.startsWith('/auth/realtime/v1/websocket')) return void stream.destroy();
      sockets.handleUpgrade(request, stream, head, (socket) => realtime.connect(socket));
    },
  );

  return {
    auth,
    state,
    provider,
    /** What the provider posts while its bot is in a meeting. */
    heard: (bot: FakeBot, speaker: string, text: string) => {
      const body = provider.said(bot, speaker, text);
      return meetingHook(meetings, provider.signed(body), body);
    },
    files: w.store.files,
    worker: (user: string, input: object) => worker(works, user, input),
    realtime,
    close: () => {
      realtime.drop();
      return server.close();
    },
    /** What another service sends to the public address of a webhook. */
    deliver: (address: string, headers: Record<string, string>, body: string) =>
      alone((sql) =>
        leaveHook(sql, address.split('/').pop()!, Object.entries(headers), Buffer.from(body)),
      ),
    /** For a second device that talks to the service without a window, such as a phone. */
    sync: (user: string, request: object) => alone((sql) => synchronizeAccount(sql, user, request)),
    routes: {
      [origins.site]: server.url + '/site',
      [origins.auth]: server.url + '/auth',
      [storage.origin]: server.url + '/storage',
    },
  };
}
export type FakeCloud = Awaited<ReturnType<typeof fakeCloud>>;
