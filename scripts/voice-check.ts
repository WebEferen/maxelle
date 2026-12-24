/**
 * Checks Maxelle voice against Google with a real key, on sound made here. It opens no microphone
 * and plays nothing. Run it yourself: GEMINI_API_KEY=... node .build/scripts/voice-check.js --run
 */
import { liveToken } from '../apps/landing/server/voice.ts';
import {
  geminiLive,
  inputRate,
  liveModel,
  liveUrl,
  lockedSetup,
  type VoiceEvent,
} from '../packages/sync/voice.ts';

console.log(
  `Model ${liveModel}. At most three minutes of connection. At the published price of $0.005 a minute of\n` +
    'sound in and $0.018 a minute out this costs less than $0.10.',
);
const key = process.env.GEMINI_API_KEY;
if (!process.argv.includes('--run') || !key) {
  console.log('Nothing was sent. Set GEMINI_API_KEY and add --run.');
  process.exit(key ? 0 : 1);
}

const stop = setTimeout(() => {
  console.error('Stopped after three minutes.');
  process.exit(1);
}, 180_000);
let failed = 0;
const check = (name: string, passed: boolean) => {
  if (!passed) failed++;
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${name}`);
};
const wait = async (done: () => boolean, ms: number) => {
  for (let at = 0; at < ms && !done(); at += 100) await new Promise((r) => setTimeout(r, 100));
  return done();
};

/** A second of a tone, as the microphone would deliver it. */
const tone = (): string => {
  const samples = Int16Array.from({ length: inputRate }, (_, i) =>
    Math.round(Math.sin((2 * Math.PI * 440 * i) / inputRate) * 8000),
  );
  return Buffer.from(samples.buffer).toString('base64');
};

const events: VoiceEvent[] = [];
const seen = (type: VoiceEvent['type']) => events.some((event) => event.type === type);
const session = () => geminiLive((event) => events.push(event));
const setup = {
  instruction:
    'You are a test. Answer in one short sentence. When asked to do something, use ask_to_do.',
  voice: 'Kore',
};

const started = Date.now();
const ends = started + 75_000;
const token = await liveToken({ key }, ends, started);
check('a token for one session is given', !!token);

const voice = session();
await voice.start(token, setup);
check('the session opens with the token and the chosen voice', true);

voice.audio(tone());
voice.say('Say the word hello.');
await wait(() => seen('turn'), 20_000);
check('sound comes back', seen('audio'));
check('with the words of it', seen('said'));

events.length = 0;
voice.say('Please send an email to Ana.');
const asked = await wait(() => seen('tool'), 20_000);
check('a tool is asked for, not done', asked);
const call = events.find((event) => event.type === 'tool');
if (call?.type === 'tool') {
  events.length = 0;
  voice.answer(call.id, call.name, 'A card is waiting for approval. Nothing was sent.');
  check('the answer to the tool is spoken about', await wait(() => seen('turn'), 20_000));
}

const again = session();
check(
  'the same token does not open a second session',
  await again.start(token, setup).then(
    () => false,
    () => true,
  ),
);
again.end();

/** One connection that asks one thing, to learn whether a session goes on with another token. */
async function turn(token: string, text: string, handle?: string) {
  const socket = new WebSocket(`${liveUrl}?access_token=${encodeURIComponent(token)}`);
  let said = '';
  let next: string | undefined;
  let done = false;
  let read = Promise.resolve();
  socket.addEventListener('open', () =>
    socket.send(
      JSON.stringify({
        setup: {
          ...lockedSetup(),
          outputAudioTranscription: {},
          sessionResumption: handle ? { handle } : {},
        },
      }),
    ),
  );
  socket.addEventListener('message', ({ data }) => {
    read = read.then(async () => {
      const message = JSON.parse(await new Response(data as Blob).text()) as {
        setupComplete?: object;
        sessionResumptionUpdate?: { newHandle?: string; resumable?: boolean };
        serverContent?: { turnComplete?: boolean; outputTranscription?: { text?: string } };
      };
      if (message.setupComplete) socket.send(JSON.stringify({ realtimeInput: { text } }));
      const update = message.sessionResumptionUpdate;
      if (update?.resumable) next = update.newHandle;
      said += message.serverContent?.outputTranscription?.text ?? '';
      done ||= message.serverContent?.turnComplete === true;
    });
  });
  let closed = '';
  socket.addEventListener('close', ({ code, reason }) => (closed = `${code} ${reason}`));
  await wait(() => (done && !!next) || !!closed, 15_000);
  socket.close();
  return { said, next, closed: done ? '' : closed };
}

const fresh = () => liveToken({ key }, Date.now() + 60_000, Date.now());
const first = await turn(await fresh(), 'Remember the word pelican. Say only: ok.');
const second = first.next
  ? await turn(await fresh(), 'Which word did I ask you to remember?', first.next)
  : undefined;
// For information only: the app opens a new session and does not rely on resumption.
console.log(
  !first.next
    ? 'No resumption handle was given.'
    : /pelican/i.test(second!.said)
      ? 'A new token resumed the session with its context. The app could use that.'
      : `A new token did not resume the session. ${second!.closed || 'The context was lost.'}`,
);

events.length = 0;
console.log('Waiting for the token to run out.');
let asking = false;
const closed = await wait(
  () => {
    if (!asking && Date.now() > ends + 2000) {
      asking = true;
      voice.say('Are you still there?');
    }
    return seen('lost');
  },
  ends - Date.now() + 12_000,
);
check('after the token runs out nothing more is answered', closed || !seen('audio'));
console.log(
  closed
    ? `The session was closed ${Math.round((Date.now() - ends) / 1000)} s after the token ran out.`
    : 'The session stayed open after the token ran out.',
);

voice.end();
clearTimeout(stop);
console.log(failed ? `${failed} failed.` : 'All passed.');
process.exit(failed ? 1 : 0);
