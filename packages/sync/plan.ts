export type Plan = 'basic' | 'premium' | 'ultimate';

/** Anything that is not clearly a paid plan is Basic. */
export const planOf = (value: unknown): Plan =>
  value === 'premium' || value === 'ultimate' ? value : 'basic';

/** Hours of the cloud computer each month. */
export const computerHours: Record<Plan, number> = { basic: 0, premium: 30, ultimate: 60 };

export const planNames: Record<Plan, string> = {
  basic: 'Basic',
  premium: 'Premium',
  ultimate: 'Ultimate',
};

/** What both apps say about Premium. It cannot be bought yet, so nothing here may promise a date. */
export const premium = {
  price: '$20 a month',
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
