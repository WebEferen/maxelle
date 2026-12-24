/**
 * What the AI Gateway charges for a million tokens, in thousandths of a dollar, so the maths stays
 * in whole numbers. It takes the list price of the provider without a margin. Read on 2026-12-24
 * from https://ai-gateway.vercel.sh/v1/models. This is for reserving: what a request really cost
 * is in its answer. A new price is a new line with the day it starts.
 */
export const priceList = [
  { model: 'openai/gpt-6-luna', from: '2026-12-24', input: 125, cached: 10, output: 500 },
  { model: 'openai/gpt-6.1-terra', from: '2026-12-24', input: 1250, cached: 50, output: 5000 },
] as const;
/** `input` above is the price of writing to the cache, because every request may do that. */

export interface Tokens {
  input: number;
  /** The part of `input` that came from the provider's cache. */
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
