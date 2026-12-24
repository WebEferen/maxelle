/**
 * What a minute of Maxelle voice costs us, from the price page of Google and how it bills: every
 * turn is billed for everything in the context. `node .build/scripts/voice-cost.js`. An estimate:
 * compare it with the bill of a real call.
 */
import { offers, includedMinutes, minutesTopUp } from '../packages/sync/plan.ts';
import { voiceSlack } from '../packages/sync/voice.ts';

/** USD per million tokens, gemini-3.8-live, paid tier (aistudio.google.com/docs/pricing, 2026-12-24). */
const price = { textIn: 0.75, audioIn: 3, textOut: 4.5, audioOut: 12 };
/** Tokens a second of sound, from the price per minute on the same page ($0.005 in, $0.018 out). */
const perSecond = { heard: 0.005 / 3e-6 / 60, spoken: 0.018 / 12e-6 / 60 };

/** Assumed. None of these is on the price page. */
const assumed = {
  /** Text tokens of the written words, for each second of speech. */
  transcript: 3.3,
  /** Text tokens of reasoning in one turn. The model always reasons and it cannot be set. */
  thinking: 50,
  /** Sales tax inside the price, and what Stripe keeps. */
  vat: 0.23,
  stripe: { share: 0.029, fixed: 0.3 },
  /** How much of what is left voice may use: in a plan the rest pays the cloud computer. */
  share: { plan: 0.25, topUp: 0.5 },
};

/** What the app and the service do, before these changes and after them. */
const setups = {
  before: {
    /** Instruction and tools, in text tokens. */
    instruction: 2750,
    result: 1500,
    trigger: 8000,
    target: 4000,
    /** A new session starts with an empty context. */
    sessionSeconds: 300,
    /** Silence was sent too, so the whole minute was heard. */
    silence: true,
    around: 0,
  },
  after: {
    instruction: 1150,
    result: 500,
    trigger: 4000,
    target: 2000,
    sessionSeconds: 120,
    silence: false,
    /** Sound sent before and after speech in each turn, in seconds. */
    around: 1.2,
  },
};

const calls = {
  quiet: { turns: 1, person: 6, agent: 8, changes: 0, tools: 0 },
  normal: { turns: 4, person: 5, agent: 6, changes: 0, tools: 0.5 },
  'lively conference': { turns: 6, person: 3, agent: 6, changes: 3, tools: 0.5 },
  'short turns nonstop': { turns: 12, person: 2, agent: 3, changes: 0, tools: 1 },
};

type Setup = (typeof setups)['after'];
type Call = (typeof calls)['normal'];

/** USD a minute, over ten minutes of such a call. */
export function perMinute(setup: Setup, call: Call, minutes = 10): number {
  const turns = minutes * call.turns;
  const gap = 60 / call.turns;
  let audio = 0;
  let text = 0;
  let age = 0;
  let cost = 0;
  let changes = 0;
  let tools = 0;
  for (let turn = 0; turn < turns; turn++) {
    changes += call.changes / call.turns;
    tools += call.tools / call.turns;
    if (age >= setup.sessionSeconds || changes >= 1) {
      audio = text = age = 0;
      changes %= 1;
    }
    age += gap;
    audio += call.person * perSecond.heard + call.agent * perSecond.spoken;
    if (tools >= 1) {
      text += setup.result;
      tools -= 1;
    }
    if (setup.instruction + text + audio > setup.trigger) {
      audio = Math.max(0, setup.target - setup.instruction - text);
      audio = Math.max(audio, call.person * perSecond.heard + call.agent * perSecond.spoken);
    }
    cost += (setup.instruction + text) * price.textIn + audio * price.audioIn;
    cost += call.agent * perSecond.spoken * price.audioOut;
    cost += ((call.person + call.agent) * assumed.transcript + assumed.thinking) * price.textOut;
  }
  const heard = setup.silence ? minutes * 60 : turns * (call.person + setup.around);
  cost += heard * perSecond.heard * price.audioIn;
  return cost / 1e6 / minutes;
}

const left = (usd: number) =>
  usd / (1 + assumed.vat) - usd * assumed.stripe.share - assumed.stripe.fixed;
const usd = (value: number) => '$' + value.toFixed(value < 1 ? 3 : 2);
const sold = [
  ['Premium', includedMinutes.premium, left(offers.premium.usd), assumed.share.plan],
  [
    'Ultimate',
    includedMinutes.ultimate,
    left(offers.ultimate.usd) - offers.ultimate.modelsUsd,
    assumed.share.plan,
  ],
  ['Top-up', minutesTopUp.minutes, left(minutesTopUp.usd), assumed.share.topUp],
] as const;

console.log('A minute of a call          before     after');
for (const [name, call] of Object.entries(calls))
  console.log(
    `${name.padEnd(26)} ${usd(perMinute(setups.before, call)).padStart(7)}  ${usd(perMinute(setups.after, call)).padStart(7)}`,
  );
console.log(
  '\nAll minutes used, after the changes (what is left of the price is after tax and Stripe)',
);
for (const [plan, minutes, money, share] of sold) {
  const costs = Object.values(calls).map((call) => perMinute(setups.after, call) * minutes);
  const fits = Math.floor((money * share) / perMinute(setups.after, calls.normal) / 10) * 10;
  console.log(
    `${plan}: ${minutes} min cost ${costs.map(usd).join(' / ')} of ${usd(money)} left. ` +
      `${share * 100} % of that pays for ${fits} normal minutes.`,
  );
}

/**
 * A changed app is bounded in time and not in turns. This is one turn a second, each billed for a
 * full context and 500 tokens of spoken reply.
 */
const flood = (60 * (setups.after.trigger * price.audioIn + 500 * price.audioOut)) / 1e6;
const hostile = includedMinutes.premium + voiceSlack.monthMinutes;
console.log(
  `\nA changed Premium app in a month: ${hostile} token minutes, ` +
    `${usd(hostile * perMinute(setups.after, calls.normal))} talking normally, ` +
    `up to about ${usd(hostile * flood)} sending a turn every second.`,
);
