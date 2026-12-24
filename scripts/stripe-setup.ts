/**
 * Creates the products, prices, customer portal and webhook in Stripe. Safe to run again.
 * STRIPE_SECRET_KEY=... node scripts/stripe-setup.ts <file for the webhook secret> [--live]
 */
import { open, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import Stripe from 'stripe';
import { apiVersion, handledEvents } from '../apps/landing/server/billing.ts';
import { cloud } from '../packages/sync/cloud.ts';
import {
  creditsText,
  dollar,
  minutesTopUp,
  monthlyModels,
  offers,
  topUp,
} from '../packages/sync/plan.ts';

export const webhookUrl = cloud.origin + '/api/stripe';

/** Software as a service for personal use, for the tax calculation. */
const taxCode = 'txcd_10103000';

interface Wanted {
  id: 'premium' | 'ultimate' | 'credits' | 'minutes';
  name: string;
  description: string;
  points: string[];
  /** On the card statement. */
  statement?: string;
  usd: number;
  lookupKey: string;
  monthly: boolean;
}
const hours = (count: number) => `${count} hours of cloud computer each month`;
const desktop = 'A whole desktop with a browser and apps your agents can use';
const wanted: Wanted[] = [
  {
    id: 'premium',
    name: 'Maxelle Premium',
    description: `A cloud computer for your agents, ${offers.premium.hours} hours a month, with models included.`,
    points: [
      hours(offers.premium.hours),
      desktop,
      'Watch your agents work, stop them or take over',
      `${creditsText(monthlyModels.premium)} credits for models each month, no key needed`,
    ],
    statement: 'MAXELLE PREMIUM',
    ...offers.premium,
    monthly: true,
  },
  {
    id: 'ultimate',
    name: 'Maxelle Ultimate',
    description: `A cloud computer for your agents, ${offers.ultimate.hours} hours a month, with models included.`,
    points: [
      hours(offers.ultimate.hours),
      desktop,
      'Watch your agents work, stop them or take over',
      `${creditsText(monthlyModels.ultimate)} credits for models each month, no key needed`,
      'Add credits when you need more',
    ],
    statement: 'MAXELLE ULTIMATE',
    ...offers.ultimate,
    monthly: true,
  },
  {
    id: 'credits',
    name: `${creditsText(topUp.modelsUsd * dollar)} Maxelle credits`,
    description: `Adds ${creditsText(topUp.modelsUsd * dollar)} credits for models to your Maxelle account. A one-time payment, not a subscription.`,
    points: [],
    ...topUp,
    monthly: false,
  },
  {
    id: 'minutes',
    name: `Maxelle voice (${minutesTopUp.minutes} minutes)`,
    description: `Adds ${minutesTopUp.minutes} minutes of Maxelle voice to your account. A one-time payment, not a subscription.`,
    points: [],
    ...minutesTopUp,
    monthly: false,
  },
];

async function price(stripe: Stripe, item: Wanted): Promise<{ product: string; price: string }> {
  const product = 'maxelle_' + item.id;
  const about = {
    name: item.name,
    description: item.description,
    images: [cloud.origin + '/icon-512.png'],
    url: cloud.origin,
    marketing_features: item.points.map((name) => ({ name })),
    tax_code: taxCode,
    metadata: { maxelle: item.id },
    ...(item.statement ? { statement_descriptor: item.statement } : {}),
  };
  await stripe.products.update(product, about).catch(async (error: unknown) => {
    if ((error as { code?: unknown }).code !== 'resource_missing') throw error;
    await stripe.products.create({ id: product, ...about });
  });
  const { data } = await stripe.prices.list({
    lookup_keys: [item.lookupKey],
    active: true,
    limit: 1,
  });
  const held = data[0];
  const matches =
    held?.unit_amount === item.usd * 100 &&
    held.currency === 'usd' &&
    held.tax_behavior === 'inclusive' &&
    (held.recurring?.interval === 'month') === item.monthly;
  if (held && matches) return { product, price: held.id };
  const made = await stripe.prices.create({
    product,
    currency: 'usd',
    unit_amount: item.usd * 100,
    tax_behavior: 'inclusive',
    lookup_key: item.lookupKey,
    transfer_lookup_key: true,
    metadata: { maxelle: item.id },
    ...(item.monthly ? { recurring: { interval: 'month' as const } } : {}),
  });
  return { product, price: made.id };
}

async function portal(stripe: Stripe, plans: { product: string; price: string }[]): Promise<void> {
  const settings = {
    business_profile: {
      privacy_policy_url: cloud.origin + '/privacy',
      terms_of_service_url: cloud.origin + '/terms',
    },
    features: {
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      subscription_cancel: { enabled: true, mode: 'at_period_end' as const },
      subscription_update: {
        enabled: true,
        default_allowed_updates: ['price' as const],
        proration_behavior: 'always_invoice' as const,
        schedule_at_period_end: { conditions: [{ type: 'decreasing_item_amount' as const }] },
        products: plans.map(({ product, price }) => ({ product, prices: [price] })),
      },
    },
    metadata: { maxelle: 'portal' },
  };
  const { data } = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
  const held = data.find((entry) => entry.metadata?.maxelle === 'portal');
  if (held) await stripe.billingPortal.configurations.update(held.id, settings);
  else await stripe.billingPortal.configurations.create(settings);
}

async function endpoint(stripe: Stripe, secretFile: string): Promise<string> {
  const events = [...handledEvents];
  const { data } = await stripe.webhookEndpoints.list({ limit: 100 });
  const held = data.find(({ url }) => url === webhookUrl);
  if (held) {
    await stripe.webhookEndpoints.update(held.id, { enabled_events: events, disabled: false });
    const stale =
      held.api_version === apiVersion
        ? ''
        : ` It uses API version ${held.api_version ?? 'of the account'}: delete it and run again.`;
    return (
      'Webhook: kept. Stripe shows its signing secret only once, so no file was written.' + stale
    );
  }
  // The file comes first: a secret that cannot be saved is lost for good.
  const file = await open(secretFile, 'wx', 0o600);
  try {
    const made = await stripe.webhookEndpoints.create({
      url: webhookUrl,
      enabled_events: events,
      api_version: apiVersion,
    });
    if (!made.secret) throw new Error('Stripe returned no signing secret.');
    await file.writeFile(made.secret);
  } catch (error) {
    await rm(secretFile, { force: true });
    throw error;
  } finally {
    await file.close();
  }
  return 'Webhook: created. Its signing secret is in the file you named.';
}

export async function setUp(stripe: Stripe, secretFile: string): Promise<string[]> {
  const made: Awaited<ReturnType<typeof price>>[] = [];
  for (const item of wanted) made.push(await price(stripe, item));
  await portal(stripe, made.slice(0, 2));
  return [
    ...wanted.map((item, index) => `${item.lookupKey}: ${made[index]!.price}`),
    'Customer portal: ready.',
    await endpoint(stripe, secretFile),
  ];
}

/** A live key moves real money, so it has to be asked for. */
export function checkKey(key: string | undefined, args: readonly string[]): string {
  if (!key) throw new Error('STRIPE_SECRET_KEY is needed.');
  if (!/^(sk|rk)_test_/.test(key) && !args.includes('--live'))
    throw new Error('This is not a test key. Pass --live if you mean it.');
  return key;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const key = checkKey(process.env.STRIPE_SECRET_KEY, args);
  const secretFile = args.find((arg) => !arg.startsWith('--'));
  if (!secretFile) throw new Error('Name a file for the webhook signing secret.');
  for (const line of await setUp(new Stripe(key, { apiVersion }), secretFile)) console.log(line);
}
