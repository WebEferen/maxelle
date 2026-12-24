/**
 * What an hour of the meeting bot costs us, from the price page of Recall.ai, beside what a minute of
 * a plan is worth. `node .build/scripts/meeting-cost.js`. An estimate: compare it with a real bill.
 */
import { includedMinutes, minutesTopUp } from '../packages/sync/plan.ts';
import { meetingBot } from '../packages/sync/meeting.ts';

/** USD an hour of recording, billed by the second (recall.ai/pricing, 2026-12-24). */
const price = { payAsYouGo: 0.5, startupProgram: 0.25, recallTranscription: 0.15 };
/** A normal minute of a call, from scripts/voice-cost.ts on the same day. */
const callMinute = 0.03;

const usd = (value: number) => '$' + value.toFixed(value < 1 ? 3 : 2);

console.log('The bot, an hour (platform captions are free, and nothing is stored)');
console.log(`Pay as you go      ${usd(price.payAsYouGo)}, ${usd(price.payAsYouGo / 60)} a minute`);
console.log(
  `Startup programme  ${usd(price.startupProgram)}, ${usd(price.startupProgram / 60)} a minute`,
);
console.log(
  `With Recall's own transcription an hour would be ${usd(price.payAsYouGo + price.recallTranscription)}. Not used.`,
);
console.log('\nIf a minute of a meeting is one minute of the plan');
for (const [name, minutes] of [
  ['Premium', includedMinutes.premium],
  ['Ultimate', includedMinutes.ultimate],
  ['Top-up', minutesTopUp.minutes],
] as const)
  console.log(
    `${name}: ${minutes} min in meetings cost ${usd((minutes * price.payAsYouGo) / 60)}, ` +
      `the same minutes in calls ${usd(minutes * callMinute)}.`,
  );
console.log(
  `\nA meeting minute costs ${Math.round((price.payAsYouGo / 60 / callMinute) * 100)} % of a call minute. ` +
    `The longest meeting (${meetingBot.longest} min) costs ${usd((meetingBot.longest * price.payAsYouGo) / 60)}, ` +
    `a whole day of one person (${meetingBot.dayEach} min) ${usd((meetingBot.dayEach * price.payAsYouGo) / 60)}.`,
);
console.log('Our own requests and rows for a meeting are not counted. They were not measured.');
