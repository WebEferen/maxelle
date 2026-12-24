/**
 * Sends one real bot into one empty meeting of yours, then takes it out and has Recall delete it.
 * Run it yourself: RECALL_API_KEY=... MEETING_LINK=... node .build/scripts/meeting-check.js --run
 * It receives no transcript: Recall sends sentences to a public address, which this computer is not.
 */
import { recall, recallBase } from '../apps/landing/server/recall.ts';
import { botLink, botMessage } from '../packages/sync/meeting.ts';

const seconds = 180;
console.log(
  `One bot, at most ${seconds / 60} minutes of writing. At $0.50 an hour this costs less than $0.05.`,
);
const key = process.env.RECALL_API_KEY;
const link = botLink(process.env.MEETING_LINK ?? '');
if (!process.argv.includes('--run') || !key || !link) {
  console.log(
    'Nothing was sent. Set RECALL_API_KEY and MEETING_LINK (Google Meet or Zoom) and add --run.',
  );
  process.exit(key && link ? 0 : 1);
}

let failed = 0;
const check = (name: string, passed: boolean) => {
  if (!passed) failed++;
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${name}`);
};
const pause = () => new Promise<void>((done) => void setTimeout(done, 3000));

// The order as the service sends it, without the address for sentences, and Recall's own words
// when it refuses.
const request: typeof fetch = async (input, init) => {
  const order = typeof init?.body === 'string' ? (JSON.parse(init.body) as Order) : undefined;
  if (order?.recording_config) delete order.recording_config.realtime_endpoints;
  const answer = await fetch(input, {
    ...init,
    ...(order ? { body: JSON.stringify(order) } : {}),
  });
  if (!answer.ok) console.log(await answer.clone().text());
  return answer;
};
interface Order {
  recording_config?: { realtime_endpoints?: unknown };
}
const provider = recall(key, request);

const id = await provider.create({
  link,
  name: 'Maxelle, notes for a check',
  message: botMessage('the owner', 'en'),
  language: 'en',
  seconds,
  hook: '',
});
check('a bot with zero data retention and the captions of the platform is accepted', true);
console.log(`Bot ${id}. Let it in from the meeting.`);

let seen: string[] = [];
let asked = false;
const leave = async () => {
  if (asked) return;
  asked = true;
  await provider.leave(id).catch(() => {});
};
process.on('SIGINT', () => void leave());

try {
  for (const until = Date.now() + 8 * 60_000; Date.now() < until; await pause()) {
    const codes = (await provider.read(id)).map(({ code }) => code);
    for (const code of codes.slice(seen.length)) console.log('    ' + code);
    seen = codes;
    if (codes.includes('done') || codes.includes('fatal')) break;
    // Long enough to see its message in the chat of the meeting.
    if (codes.includes('in_call_recording') && !asked) {
      await new Promise((done) => void setTimeout(done, 30_000));
      await leave();
    }
  }
  check('it was let in and wrote', seen.includes('in_call_recording'));
  check('it left', seen.includes('done') || seen.includes('call_ended'));
} finally {
  await leave();
  await provider.forget(id).then(
    () => check('its data is asked to be deleted', true),
    () => check('its data is asked to be deleted', false),
  );
  const answer = await request(recallBase + encodeURIComponent(id) + '/', {
    headers: { Authorization: 'Token ' + key },
  });
  const bot = (await answer.json().catch(() => ({}))) as {
    recordings?: unknown[];
    recording_config?: { retention?: unknown };
  };
  check('Recall says it keeps nothing', bot.recording_config?.retention === null);
  console.log('Recordings it still lists:', JSON.stringify(bot.recordings ?? []));
}
console.log('Check yourself: the message in the meeting chat, and the usage page of Recall.');
console.log(failed ? `${failed} failed.` : 'All passed.');
process.exit(failed ? 1 : 0);
