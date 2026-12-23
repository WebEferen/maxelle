/**
 * What Google charges for a million tokens, in thousandths of a dollar, so the maths stays in
 * whole numbers. Read on 2026-12-23 from https://ai.google.dev/gemini-api/docs/pricing (paid
 * tier, standard). A new price is a new line with the day it starts.
 */
export const priceList = [
  { model: 'gemini-3.8-flash', from: '2026-12-23', input: 750, cached: 75, output: 3750 },
  { model: 'gemini-3.8-flash', from: '2027-01-01', input: 1500, cached: 150, output: 7500 },
  { model: 'gemini-3.5-flash-lite', from: '2026-12-23', input: 300, cached: 30, output: 2500 },
] as const;

export interface Tokens {
  input: number;
  /** The part of `input` that Google served from its cache. */
  cached?: number;
  output: number;
}
export type Price = (typeof priceList)[number];

export function priceOf(model: string, now: number): Price {
  const listed = priceList.filter((price) => price.model === model);
  const price = listed.findLast(({ from }) => Date.parse(from) <= now) ?? listed[0];
  if (!price) throw new Error('No price for this model.');
  return price;
}

/** Millionths of a dollar, rounded up. */
export function costOf(price: Price, { input, cached = 0, output }: Tokens): number {
  const fresh = Math.max(0, input - cached);
  return Math.ceil(
    (fresh * price.input + Math.min(cached, input) * price.cached + output * price.output) / 1000,
  );
}

/** The most output tokens that `budget` still pays for after the input. */
export const outputWithin = (price: Price, budget: number, input: number): number =>
  Math.max(0, Math.floor((budget * 1000 - input * price.input) / price.output));
