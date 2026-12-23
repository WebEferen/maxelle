export type Plan = 'basic' | 'premium' | 'ultimate';

/** Anything that is not clearly a paid plan is Basic. */
export const planOf = (value: unknown): Plan =>
  value === 'premium' || value === 'ultimate' ? value : 'basic';

export const planNames: Record<Plan, string> = {
  basic: 'Basic',
  premium: 'Premium',
  ultimate: 'Ultimate',
};

export type PaidPlan = Exclude<Plan, 'basic'>;

/** Every price and allowance. The service, the setup script and the app all read them here. */
export const offers = {
  premium: { usd: 20, hours: 30, modelsUsd: 0, lookupKey: 'maxelle_premium_monthly' },
  ultimate: { usd: 39, hours: 60, modelsUsd: 7, lookupKey: 'maxelle_ultimate_monthly' },
} as const;
/** Hours of the cloud computer each month. */
export const computerHours: Record<Plan, number> = {
  basic: 0,
  premium: offers.premium.hours,
  ultimate: offers.ultimate.hours,
};
/** Space for synced documents. Without a plan nothing new is uploaded and what is there can be read. */
export const documentSpace: Record<Plan, number> = {
  basic: 0,
  premium: 5 * 1024 ** 3,
  ultimate: 20 * 1024 ** 3,
};
export const topUp = { usd: 10, modelsUsd: 6, lookupKey: 'maxelle_credits_10' } as const;
/** Credits are counted in millionths of a dollar. */
export const dollar = 1_000_000;

/** The only pages a payment may open. */
export const paymentHosts = ['checkout.stripe.com', 'billing.stripe.com'] as const;

export interface Billing {
  /** Whether this person may buy or manage a plan. */
  open: boolean;
  subscribed: boolean;
  renewsAt?: string;
  endsAt?: string;
  /** Millionths of a dollar. */
  credits: number;
}

export function billingOf(value: unknown): Billing | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { open, subscribed, renewsAt, endsAt, credits } = value as Record<string, unknown>;
  return {
    open: open === true,
    subscribed: subscribed === true,
    ...(typeof renewsAt === 'string' ? { renewsAt } : {}),
    ...(typeof endsAt === 'string' ? { endsAt } : {}),
    credits: typeof credits === 'number' && credits > 0 ? credits : 0,
  };
}

/** What both apps say about Premium while it cannot be bought, so nothing here may promise a date. */
export const premium = {
  price: `$${offers.premium.usd} a month`,
  title: 'A computer of their own',
  lead: 'Your agents keep working in the cloud while your own computer is off.',
  points: [
    'Automations run on time, also with your laptop closed',
    'Agents use a browser and files on their own cloud computer',
    'Watch them work, stop them or take over',
    'Purchases, messages and deletions still wait for your yes',
  ],
  soon: 'Premium is not open yet. Everything else in Maxelle stays free.',
} as const;
