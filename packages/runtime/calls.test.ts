import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { geminiLive, type VoiceEvent } from '../sync/voice.js';
import { fakeVoices } from '../sync/voice-testing.js';
import { createLiveCalls } from './calls.js';

/** What a client of the Live API sends. */
interface Message {
  setup?: {
    model: string;
    systemInstruction: { parts: { text: string }[] };
    generationConfig: {
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: string } } };
    };
  };
  realtimeInput?: { text?: string; audio?: unknown };
  toolResponse?: unknown;
}
interface Peer {
  on(event: 'message', listener: (data: Buffer) => void): void;
  send(data: Buffer): void;
  terminate(): void;
}
interface Server {
  once(event: 'listening', listener: () => void): void;
  on(event: 'connection', listener: (socket: Peer, request: { url?: string }) => void): void;
  address(): { port: number };
  close(): void;
  clients: Set<Peer>;
}
// The types of `ws` that reach the root are those of an older version.
const { WebSocketServer } = createRequire(import.meta.url)('ws') as {
  WebSocketServer: new (options: { port: number; host: string }) => Server;
};

/** Speaks as much of the protocol of the Live API as a call needs. */
async function liveServer() {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const tokens: string[] = [];
  const got: Message[] = [];
  server.on('connection', (socket, request) => {
    tokens.push(new URL(request.url!, 'http://local').searchParams.get('access_token')!);
    const send = (message: object) => socket.send(Buffer.from(JSON.stringify(message)));
    socket.on('message', (data) => {
      const message = JSON.parse(String(data)) as Message;
      got.push(message);
      if (message.setup) send({ setupComplete: {} });
      if (message.realtimeInput?.text) {
        send({ serverContent: { inputTranscription: { text: 'Hi' } } });
        send({
          serverContent: {
            outputTranscription: { text: 'Hello.' },
            modelTurn: { parts: [{ inlineData: { data: 'AAAA' } }] },
          },
        });
        send({ toolCall: { functionCalls: [{ id: 'c1', name: 'ask_to_do', args: {} }] } });
        send({ serverContent: { interrupted: true } });
        send({ serverContent: { turnComplete: true } });
      }
    });
  });
  const { port } = server.address();
  return { url: `ws://127.0.0.1:${port}`, tokens, got, server };
}

const until = async (done: () => boolean) => {
  for (let i = 0; i < 300 && !done(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(done());
};

test('the Live protocol: setup, sound both ways, text, a tool, an interruption', async () => {
  const live = await liveServer();
  const events: VoiceEvent[] = [];
  let at = 1000;
  const voice = geminiLive((event) => events.push(event), { url: live.url, now: () => at });
  await voice.start('auth_tokens/a b', { instruction: 'Be brief.', voice: 'Kore' });
  const setup = live.got[0]!.setup!;
  assert.equal(live.tokens[0], 'auth_tokens/a b');
  assert.equal(setup.model, 'models/gemini-3.8-live');
  assert.equal(setup.systemInstruction.parts[0].text, 'Be brief.');
  assert.equal(
    setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
    'Kore',
  );
  voice.audio('UElDTQ==');
  voice.say('go');
  await until(() => events.some((event) => event.type === 'turn'));
  assert.deepEqual(live.got[1]!.realtimeInput!.audio, {
    data: 'UElDTQ==',
    mimeType: 'audio/pcm;rate=16000',
  });
  assert.deepEqual(
    events.map((event) => event.type),
    ['heard', 'said', 'audio', 'tool', 'interrupted', 'turn'],
  );
  voice.answer('c1', 'ask_to_do', 'Done.');
  await until(() => live.got.some((message) => message.toolResponse));
  at = 62_000;
  assert.equal(voice.minutesUsed(), 2);
  voice.end();
  live.server.close();
});

test('a server that goes away is reported once', async () => {
  const live = await liveServer();
  const events: VoiceEvent[] = [];
  const voice = geminiLive((event) => events.push(event), { url: live.url });
  await voice.start('t', { instruction: 'x', voice: 'Kore' });
  for (const socket of live.server.clients) socket.terminate();
  live.server.close();
  await until(() => events.length > 0);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(events, [{ type: 'lost' }]);
});

const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

function held({ ms = 120_000 } = {}) {
  let at = 1000;
  const asked: Record<string, unknown>[] = [];
  const voices = fakeVoices();
  const granted = { ms };
  let release = () => {};
  const gate = {
    hold: false,
    open: () => release(),
  };
  const calls = createLiveCalls({
    service: async (body) => {
      asked.push(body as Record<string, unknown>);
      if (gate.hold && (body as { do: string }).do === 'token')
        await new Promise<void>((resolve) => (release = resolve));
      return (body as { do: string }).do === 'end'
        ? { left: 90 }
        : { id: 'r1', token: 't' + asked.length, ms: granted.ms, left: 95 };
    },
    session: voices.session,
    now: () => at,
  });
  const act = (body: Record<string, unknown>) =>
    calls.act(body as never) as Promise<{
      events: unknown[];
      renew: boolean;
      ended?: string;
      swapped?: boolean;
    }>;
  const open = () => act({ do: 'open', instruction: 'x', voice: 'Kore' });
  return { act, open, asked, voices, granted, calls, gate, pass: (by: number) => (at += by) };
}

test('the window gets events and time, and never a token', async () => {
  const { act, open, asked, voices, pass } = held();
  const opened = await open();
  assert.deepEqual(opened, { id: 'r1', ms: 120_000, left: 95 });
  voices.last().emit({ type: 'said', text: 'Yes.' });
  const first = await act({ do: 'step', id: 'r1', audio: 'AAAA' });
  assert.deepEqual(first.events, [{ type: 'said', text: 'Yes.' }]);
  assert.equal(first.renew, false);
  assert.ok(!JSON.stringify([opened, first]).includes('t1'));
  assert.deepEqual(voices.last().heard, ['AAAA']);
  await act({ do: 'step', id: 'r1', pause: true });
  assert.equal(voices.last().paused, 1);
  pass(110_000);
  assert.equal((await act({ do: 'step', id: 'r1' })).renew, true);
  const before = voices.last();
  await act({ do: 'prepare', id: 'r1', instruction: 'y', voice: 'Puck', say: 'Go on.' });
  await settled();
  // Until the window says it is quiet, the running connection goes on serving.
  assert.equal((await act({ do: 'step', id: 'r1', audio: 'BBBB' })).swapped, undefined);
  assert.deepEqual(before.heard, ['AAAA', 'BBBB']);
  assert.equal(before.ended, false);
  assert.equal((await act({ do: 'step', id: 'r1', swap: true })).swapped, true);
  assert.equal(before.ended, true);
  assert.equal(voices.last().token, 't2');
  assert.deepEqual(voices.last().said, ['Go on.']);
  before.emit({ type: 'said', text: 'late' });
  assert.deepEqual((await act({ do: 'step', id: 'r1' })).events, []);
  assert.deepEqual(await act({ do: 'close', id: 'r1' }), { left: 90 });
  assert.deepEqual(asked.at(-1), { do: 'end', id: 'r1' });
  await assert.rejects(act({ do: 'step', id: 'r1' }), { status: 409 });
});

test('a token that ends before the next connection is ready loses nothing said', async () => {
  const { act, open, voices, pass, gate } = held();
  await open();
  pass(115_000);
  gate.hold = true;
  await act({ do: 'prepare', id: 'r1', instruction: 'y', voice: 'Kore' });
  pass(10_000);
  const before = voices.last();
  before.emit({ type: 'lost' });
  const waiting = await act({ do: 'step', id: 'r1', audio: 'CCCC' });
  assert.equal(waiting.ended, undefined);
  gate.open();
  await settled();
  assert.equal((await act({ do: 'step', id: 'r1' })).swapped, true);
  assert.deepEqual(voices.last().heard, ['CCCC']);
});

test('out of time or out of connection, the call is ended and says which', async () => {
  const gone = held({ ms: 60_000 });
  await gone.open();
  gone.pass(61_000);
  assert.equal((await gone.act({ do: 'step', id: 'r1' })).ended, 'minutes');
  assert.equal(gone.voices.last().ended, true);
  const lost = held();
  await lost.open();
  lost.voices.last().emit({ type: 'lost' });
  assert.equal((await lost.act({ do: 'step', id: 'r1' })).ended, 'lost');
  assert.deepEqual(lost.asked.at(-1), { do: 'end', id: 'r1' });
});

test('a session that does not start gives the minutes back', async () => {
  const { open, asked, voices } = held();
  voices.fail = true;
  await assert.rejects(open(), {
    status: 502,
    message: 'There is no connection to Maxelle voice.',
  });
  assert.deepEqual(asked.at(-1), { do: 'end', id: 'r1' });
});
