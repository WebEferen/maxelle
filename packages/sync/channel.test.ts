import assert from 'node:assert/strict';
import test from 'node:test';
import { openChannel, type ChannelOptions, type Peer } from './channel.js';
import { fakeRealtime, socketServer } from './realtime-testing.js';

async function until(done: () => boolean, why: string): Promise<void> {
  for (const end = Date.now() + 5000; !done(); ) {
    assert.ok(Date.now() < end, why);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function world() {
  const users = new Map<string, string>();
  const realtime = fakeRealtime((token) => users.get(token));
  const server = socketServer({ port: 0, host: '127.0.0.1' });
  server.on('connection', (socket) => realtime.connect(socket));
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as { port: number };
  const asked: string[] = [];
  const open = (device: string, patch: Partial<ChannelOptions> = {}, user = 'ann') => {
    const seen = { peers: undefined as Peer[] | undefined, looks: 0, sessions: 0 };
    const channel = openChannel({
      here: { device, kind: 'computer' },
      async session() {
        const access = `${device}-${++seen.sessions}`;
        users.set(access, user);
        return { user, access, expires: Date.now() + 3_600_000 };
      },
      socket: (url) => {
        asked.push(url);
        return new WebSocket(`ws://127.0.0.1:${port}`);
      },
      peers: (peers) => (seen.peers = peers),
      look: () => void seen.looks++,
      ...patch,
    });
    return { channel, seen, devices: () => seen.peers?.map((peer) => peer.device).sort() };
  };
  return {
    realtime,
    users,
    asked,
    open,
    close: () => {
      realtime.drop();
      server.close();
    },
  };
}

test('devices see each other come and go, and hear a look only from another one', async () => {
  const w = await world();
  const desk = w.open('desk');
  await until(() => !!desk.seen.peers, 'not joined');
  const phone = w.open('phone', { here: { device: 'phone', kind: 'phone' } });
  await until(() => desk.devices()?.join() === 'desk,phone', 'the phone was not seen');
  await until(() => phone.devices()?.join() === 'desk,phone', 'the desk was not seen');
  assert.ok(w.asked[0]!.startsWith('wss://auth.maxelle.ai/realtime/v1/websocket?apikey='));
  const track = w.realtime.received.find(({ event }) => event === 'presence')!;
  assert.deepEqual(track.payload.payload, { device: 'desk', kind: 'computer' });

  const [before, own] = [desk.seen.looks, phone.seen.looks];
  phone.channel.look();
  await until(() => desk.seen.looks === before + 1, 'no look');
  await pause(30);
  assert.equal(phone.seen.looks, own);

  desk.channel.close();
  await until(() => phone.devices()?.join() === 'phone', 'the goodbye was not seen');
  assert.ok(w.realtime.received.some(({ event }) => event === 'phx_leave'));
  phone.channel.close();
  w.close();
});

test("another person's channel is refused, and a refusal is not hammered", async () => {
  const w = await world();
  const eve = w.open('eve', {
    session: async () => ({ user: 'ann', access: 'stolen', expires: Date.now() + 3_600_000 }),
    timing: { retry: 40 },
  });
  await pause(600);
  // Half of 40, 80, 160 and 320 ms is the least the waits can add up to.
  assert.ok(
    w.realtime.connections >= 2 && w.realtime.connections <= 6,
    `${w.realtime.connections}`,
  );
  assert.equal(eve.seen.peers, undefined);
  assert.equal(eve.seen.looks, 0);
  eve.channel.close();
  w.close();
});

test('a failing session is asked again more and more rarely', async () => {
  let tries = 0;
  const channel = openChannel({
    here: { device: 'desk', kind: 'computer' },
    session: async () => {
      tries++;
      throw new Error('401');
    },
    look: () => {},
    timing: { retry: 40 },
  });
  await pause(600);
  assert.ok(tries >= 2 && tries <= 6, `${tries}`);
  channel.close();
});

test('a new token goes to the open channel before the old one ends', async () => {
  const w = await world();
  let count = 0;
  const desk = w.open('desk', {
    async session() {
      const access = 'token-' + ++count;
      w.users.set(access, 'ann');
      return { user: 'ann', access, expires: Date.now() + 100 };
    },
    timing: { early: 50, soonest: 30 },
  });
  await until(
    () => w.realtime.received.some(({ event }) => event === 'access_token'),
    'no new token',
  );
  const sent = w.realtime.received.find(({ event }) => event === 'access_token')!;
  assert.equal(sent.payload.access_token, 'token-2');
  assert.equal(w.realtime.connections, 1);
  desk.channel.close();
  w.close();
});

test('it comes back after the server ends it, and after silence', async () => {
  const w = await world();
  const desk = w.open('desk', { timing: { retry: 10, beat: 40 } });
  await until(() => !!desk.seen.peers, 'not joined');
  w.realtime.expire();
  await until(() => w.realtime.connections === 2 && !!desk.seen.peers, 'not back');
  w.realtime.silent = true;
  await until(() => desk.seen.peers === undefined, 'the silence was not noticed');
  desk.channel.look();
  w.realtime.silent = false;
  const phone = w.open('phone');
  await until(() => !!desk.seen.peers, 'not back after silence');
  // What could not be said while away is said after joining.
  await until(
    () => w.realtime.received.some(({ event }) => event === 'broadcast'),
    'the owed look was lost',
  );
  desk.channel.close();
  phone.channel.close();
  w.close();
});
