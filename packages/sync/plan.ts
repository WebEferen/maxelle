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
  premium: { usd: 20, hours: 30, modelsUsd: 2, lookupKey: 'maxelle_premium_monthly' },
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
/** What people see: one credit is a thousandth of a dollar of models, about one short answer. */
const credit = dollar / 1000;
/** Less than a credit still counts as one, so 0 means that nothing is left. */
export const creditsText = (amount: number): string =>
  Math.ceil(Math.max(0, amount) / credit).toLocaleString('en-US');

/** What a plan pays for our models in a calendar month, in millionths. The rest does not carry over. */
export const monthlyModels: Record<Plan, number> = {
  basic: 0,
  premium: offers.premium.modelsUsd * dollar,
  ultimate: offers.ultimate.modelsUsd * dollar,
};
/** Not decided yet: how many months bought credits last. Null means they do not expire. */
export const boughtCreditsMonths: number | null = null;

/** Minutes of calls and meetings each month. */
export const includedMinutes: Record<Plan, number> = { basic: 0, premium: 100, ultimate: 300 };
export const minutesTopUp = { usd: 10, minutes: 200, lookupKey: 'maxelle_minutes_10' } as const;
/** Nothing uses minutes yet, so nobody is shown them. */
export const callsOpen: boolean = false;
/** A bot that joins meetings. While closed nothing about it is offered anywhere. */
export const meetingBotsOpen: boolean = false;

/** The only pages a payment may open. */
export const paymentHosts = ['checkout.stripe.com', 'billing.stripe.com'] as const;

export interface Billing {
  /** Whether this person may buy or manage a plan. */
  open: boolean;
  subscribed: boolean;
  renewsAt?: string;
  endsAt?: string;
  /** Everything left for our models, the month's quota included, in millionths of a dollar. */
  credits: number;
  /** The month's part of the plan and what is left of it. */
  quota?: { left: number; of: number };
  /** Credits used this calendar month. */
  spent?: number;
  /** Models on our account can be used now. */
  models?: boolean;
  minutes?: Minutes;
  /** A bot can be sent into a meeting. */
  meetingBot?: boolean;
}
export interface Minutes {
  used: number;
  included: number;
}

export function billingOf(value: unknown): Billing | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { open, subscribed, renewsAt, endsAt, credits, quota, spent, models, minutes, meetingBot } =
    value as Record<string, unknown>;
  const { used, included } = (minutes ?? {}) as Record<string, unknown>;
  const { left, of } = (quota ?? {}) as Record<string, unknown>;
  return {
    open: open === true,
    subscribed: subscribed === true,
    ...(typeof renewsAt === 'string' ? { renewsAt } : {}),
    ...(typeof endsAt === 'string' ? { endsAt } : {}),
    credits: typeof credits === 'number' && credits > 0 ? credits : 0,
    ...(typeof left === 'number' && typeof of === 'number' && of > 0
      ? { quota: { left: Math.min(of, Math.max(0, left)), of } }
      : {}),
    ...(typeof spent === 'number' && spent > 0 ? { spent } : {}),
    ...(models === true ? { models: true } : {}),
    ...(meetingBot === true ? { meetingBot: true } : {}),
    ...(typeof used === 'number' && typeof included === 'number' && included > 0
      ? { minutes: { used, included } }
      : {}),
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

/** Whether Maxelle works in the cloud for this account, and which device it is there. */
export interface CloudWork {
  on: boolean;
  device?: { id: string; name: string };
}
export function cloudWorkOf(value: unknown): CloudWork | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { on, device } = value as { on?: unknown; device?: { id?: unknown; name?: unknown } };
  return {
    on: on === true,
    ...(typeof device?.id === 'string' && typeof device.name === 'string'
      ? { device: { id: device.id, name: device.name } }
      : {}),
  };
}

/** The same promise on every device. It has to say that the data is readable while it works. */
export const cloudWork = {
  title: 'Work in the cloud when my computer is off',
  hint: 'Off unless you turn it on. Maxelle then answers your phone, writes documents and lets agents work together on a computer we host, with the models of your plan or your own API key. Agents with a model on your own computer wait for it. For that our server keeps your sync code, sealed, and your synced data can be read on that computer while it works. That includes the names of your places and the tasks and events they belong to, but not where they are, and the sign-ins of integrations you let work there. Turning this off deletes the code and that computer. It uses the hours of your cloud computer, and anything that goes out still waits for your yes.',
  /** For a small screen: the main fact in the row, the rest of the promise behind Know more. */
  short: 'Our server can read your synced data while it works.',
  points: [
    {
      icon: 'chats',
      title: 'What it does',
      text: 'Answers your phone, writes documents and lets agents work together, with the models of your plan or your own API key. Agents with a model on your own computer wait for it.',
    },
    {
      icon: 'key',
      title: 'What we can read',
      text: 'Our server keeps your sync code, sealed. Your synced data can be read on a computer we host while it works. That includes the names of your places and the tasks and events they belong to, but not where they are, and the sign-ins of integrations you let work there.',
    },
    {
      icon: 'check',
      title: 'What waits for you',
      text: 'Anything that goes out still waits for your yes.',
    },
    {
      icon: 'clock',
      title: 'What it uses',
      text: 'The hours of your cloud computer.',
    },
    {
      icon: 'close',
      title: 'When you turn it off',
      text: 'The code and that computer are deleted. It stays off unless you turn it on.',
    },
  ],
} as const;
