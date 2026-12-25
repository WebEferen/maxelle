/** Supabase Realtime as far as the channel uses it: private joins, presence and broadcast. */
import { createRequire } from 'node:module';

/** The part of a socket of `ws` this uses. */
export interface Socket {
  send(data: string): void;
  on(event: 'message', run: (data: unknown) => void): void;
  on(event: 'close', run: () => void): void;
  terminate(): void;
}
export interface Server {
  on(event: 'connection', run: (socket: Socket) => void): void;
  once(event: 'listening', run: () => void): void;
  handleUpgrade(
    request: unknown,
    stream: unknown,
    head: unknown,
    done: (socket: Socket) => void,
  ): void;
  address(): unknown;
  close(): void;
}
export const socketServer = (options: object): Server => {
  const { WebSocketServer } = createRequire(import.meta.url)('ws') as {
    WebSocketServer: new (options: object) => Server;
  };
  return new WebSocketServer(options);
};

interface Member {
  socket: Socket;
  topic: string;
  key: string;
  meta?: object;
}
export interface Frame {
  topic: string;
  event: string;
  payload: Record<string, unknown>;
  ref: string | null;
}

/** `userOf` gives the id a token was issued for, as `auth.uid()` would. */
export function fakeRealtime(userOf: (token: string) => string | undefined) {
  const members = new Set<Member>();
  const sockets = new Set<Socket>();
  let refs = 0;
  const say = (socket: Socket, topic: string, event: string, payload: object, ref?: unknown) =>
    socket.send(JSON.stringify({ topic, event, payload, ref: ref ?? null }));
  const others = (topic: string, not?: Socket) =>
    [...members].filter((member) => member.topic === topic && member.socket !== not);
  const entry = (member: Member) => ({ [member.key]: { metas: [member.meta] } });

  function leave(socket: Socket): void {
    for (const member of members) {
      if (member.socket !== socket) continue;
      members.delete(member);
      if (member.meta)
        for (const other of others(member.topic))
          say(other.socket, member.topic, 'presence_diff', { joins: {}, leaves: entry(member) });
    }
  }

  const realtime = {
    /** Everything clients sent. */
    received: [] as Frame[],
    /** Stops answering, as a connection that died without saying so. */
    silent: false,
    connections: 0,
    connect(socket: Socket): void {
      realtime.connections++;
      sockets.add(socket);
      socket.on('close', () => {
        sockets.delete(socket);
        leave(socket);
      });
      socket.on('message', (data) => {
        const frame = JSON.parse(String(data)) as Frame;
        const { topic, event, payload, ref } = frame;
        realtime.received.push(frame);
        if (realtime.silent) return;
        const mine = [...members].find((member) => member.socket === socket);
        if (topic === 'phoenix') return say(socket, topic, 'phx_reply', { status: 'ok' }, ref);
        if (event === 'phx_join') {
          const config = payload.config as { private?: boolean; presence?: { key?: string } };
          const user = userOf(String(payload.access_token));
          if (!config.private || !user || topic !== 'realtime:account:' + user)
            return say(
              socket,
              topic,
              'phx_reply',
              { status: 'error', response: { reason: 'Unauthorized: not your channel' } },
              ref,
            );
          members.add({ socket, topic, key: config.presence?.key ?? String(++refs) });
          say(socket, topic, 'phx_reply', { status: 'ok', response: {} }, ref);
          const state = others(topic, socket).filter((member) => member.meta);
          return say(socket, topic, 'presence_state', Object.assign({}, ...state.map(entry)));
        }
        if (!mine) return;
        if (event === 'phx_leave') return leave(socket);
        if (event === 'presence') {
          mine.meta = { ...(payload.payload as object), phx_ref: String(++refs) };
          for (const other of others(topic))
            say(other.socket, topic, 'presence_diff', { joins: entry(mine), leaves: {} });
        }
        if (event === 'broadcast')
          for (const other of others(topic, socket)) say(other.socket, topic, event, payload);
      });
    },
    /** The server ends every channel, as at a restart or when a token ran out. */
    expire(): void {
      for (const { socket, topic } of members)
        say(socket, topic, 'system', { status: 'error', message: 'Token has expired' });
    },
    drop(): void {
      for (const socket of sockets) socket.terminate();
    },
  };
  return realtime;
}
export type FakeRealtime = ReturnType<typeof fakeRealtime>;
