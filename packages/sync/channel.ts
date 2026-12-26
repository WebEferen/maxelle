/**
 * The one private Realtime channel of an account. Presence tells which devices are connected,
 * `look` tells the others to sync now, and `live` carries a view of a computer to a phone, sealed
 * by the two of them. Nothing else may go through it.
 */
import { cloud } from './cloud.js';

export type PeerKind = 'computer' | 'phone';
export interface Peer {
  /** The id the device uses in its synced records. */
  device: string;
  kind: PeerKind;
}
export interface ChannelSession {
  /** The id of the sign-in, which the policy of the database compares with the topic. */
  user: string;
  access: string;
  expires: number;
}
export interface ChannelOptions {
  here: Peer;
  /** As the caller keeps it, renewed when it is close to its end. */
  session(): Promise<ChannelSession>;
  socket?: (url: string) => WebSocket;
  /** Who is connected, or nothing while that is not known. */
  peers?(peers: Peer[] | undefined): void;
  /** Something new may wait: another device said so, or this one was away. */
  look(): void;
  /** A sealed parcel of a view. Everybody on the channel gets it, so it says who it is for. */
  live?(parcel: unknown): void;
  timing?: Partial<typeof timing>;
}
export interface Channel {
  /** Tells the others, now or as soon as the channel is joined. */
  look(): void;
  /** False when the channel is not joined. The parcel is gone then. */
  live(parcel: object): boolean;
  close(): void;
}

const timing = {
  beat: 25_000,
  retry: 1000,
  most: 5 * 60_000,
  /** A connection that held this long starts the waiting from the beginning. */
  steady: 30_000,
  /** Before the end of a token. The session is renewed within a minute of it. */
  early: 50_000,
  soonest: 5000,
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

export function channelAddress(): string {
  // Written out of the text: the URL of React Native leaves parts of the standard out.
  const base = cloud.auth.replace(/^https:/, 'wss:').replace(/\/auth\/v1$/, '/realtime/v1');
  return `${base}/websocket?apikey=${cloud.publishableKey}&vsn=1.0.0`;
}

export function openChannel(options: ChannelOptions): Channel {
  const times = { ...timing, ...options.timing };
  const socketTo = options.socket ?? ((url: string) => new WebSocket(url));
  /** Entries of presence by their reference. */
  const here = new Map<string, Peer>();
  let socket: WebSocket | undefined;
  let topic = '';
  let ref = 0;
  let joinRef = '';
  let joined = 0;
  let since = 0;
  let unanswered = false;
  let listed = false;
  let owed = false;
  let attempt = 0;
  let closed = false;
  let round = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let renewal: ReturnType<typeof setTimeout> | undefined;
  let beaten = Date.now();

  function send(event: string, payload: object, to = topic): string {
    const id = String(++ref);
    if (socket?.readyState === 1)
      socket.send(
        JSON.stringify({
          topic: to,
          event,
          payload,
          ref: id,
          join_ref: to === topic ? joinRef || id : null,
        }),
      );
    return id;
  }

  function down(): void {
    round++;
    clearTimeout(retry);
    clearTimeout(renewal);
    const old = socket;
    socket = undefined;
    if (old) {
      old.onopen = old.onmessage = old.onclose = null;
      old.close();
    }
    here.clear();
    joinRef = '';
    unanswered = false;
    if (listed) options.peers?.(undefined);
    listed = false;
  }

  function again(): void {
    if (joined && Date.now() - joined > times.steady) attempt = 0;
    joined = 0;
    down();
    if (closed) return;
    const wait = Math.min(times.most, times.retry * 2 ** attempt++);
    retry = setTimeout(() => void connect(), wait * (0.5 + Math.random() / 2));
  }

  function renewLater(expires: number): void {
    const wait = Math.max(times.soonest, expires - times.early - Date.now());
    renewal = setTimeout(() => {
      const mine = round;
      options.session().then(
        (next) => {
          if (mine !== round) return;
          send('access_token', { access_token: next.access });
          renewLater(next.expires);
        },
        () => mine === round && again(),
      );
    }, wait);
  }

  async function connect(): Promise<void> {
    down();
    const mine = round;
    since = Date.now();
    try {
      const session = await options.session();
      if (mine !== round || closed) return;
      topic = 'realtime:account:' + session.user;
      socket = socketTo(channelAddress());
      socket.onopen = () => {
        joinRef = send('phx_join', {
          config: {
            broadcast: { self: false, ack: false },
            presence: { key: options.here.device, enabled: true },
            private: true,
          },
          access_token: session.access,
        });
        renewLater(session.expires);
      };
      socket.onmessage = ({ data }) => take(data);
      socket.onclose = () => again();
    } catch {
      if (mine === round) again();
    }
  }

  function add(state: unknown): void {
    for (const entry of Object.values(record(state)))
      for (const meta of (record(entry).metas as unknown[] | undefined) ?? []) {
        const { phx_ref, device, kind } = record(meta);
        if (
          typeof phx_ref === 'string' &&
          typeof device === 'string' &&
          device.length <= 64 &&
          (kind === 'computer' || kind === 'phone')
        )
          here.set(phx_ref, { device, kind });
      }
  }

  function tell(): void {
    if (!listed) return;
    options.peers?.([...new Map([...here.values()].map((peer) => [peer.device, peer])).values()]);
  }

  function take(data: unknown): void {
    let message: Record<string, unknown>;
    try {
      message = record(JSON.parse(String(data)));
    } catch {
      return;
    }
    const { event } = message;
    const payload = record(message.payload);
    if (message.topic === 'phoenix') {
      unanswered = false;
      return;
    }
    if (message.topic !== topic) return;
    if (event === 'phx_reply' && message.ref === joinRef) {
      if (payload.status !== 'ok') return again();
      joined = Date.now();
      send('presence', { type: 'presence', event: 'track', payload: options.here });
      if (owed) look();
      options.look();
    } else if (event === 'presence_state') {
      here.clear();
      add(payload);
      listed = true;
      tell();
    } else if (event === 'presence_diff') {
      for (const entry of Object.values(record(payload.leaves)))
        for (const meta of (record(entry).metas as unknown[] | undefined) ?? [])
          here.delete(String(record(meta).phx_ref));
      add(payload.joins);
      tell();
    } else if (event === 'broadcast') {
      if (payload.event === 'look') options.look();
      else if (payload.event === 'live') options.live?.(payload.payload);
    } else if (
      event === 'phx_error' ||
      event === 'phx_close' ||
      (event === 'system' && payload.status === 'error')
    )
      again();
  }

  function look(): void {
    owed = !joined;
    if (joined) send('broadcast', { type: 'broadcast', event: 'look', payload: {} });
  }

  const beat = setInterval(() => {
    const now = Date.now();
    // The computer slept. What was open before is likely dead, and waiting longer helps nobody.
    const slept = now - beaten > times.beat * 2;
    beaten = now;
    if (slept) {
      attempt = 0;
      joined = 0;
      void connect();
    } else if (!socket) return;
    else if (unanswered || (!joined && now - since >= times.beat)) again();
    else {
      unanswered = true;
      send('heartbeat', {}, 'phoenix');
    }
  }, times.beat);

  void connect();
  return {
    look,
    live(parcel) {
      if (joined) send('broadcast', { type: 'broadcast', event: 'live', payload: parcel });
      return !!joined;
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(beat);
      if (joined) send('phx_leave', {});
      down();
    },
  };
}
