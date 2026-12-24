import Stripe from 'stripe';
import { cloud } from '../../../packages/sync/cloud.ts';
import {
  boughtCreditsMonths,
  callsOpen,
  dollar,
  meetingBotsOpen,
  minutesTopUp,
  monthlyCreditsCarryOver,
  offers,
  topUp,
  type Billing,
  type PaidPlan,
} from '../../../packages/sync/plan.ts';
import { inTransaction, ServiceError, type Sql } from '../../../packages/sync/service.ts';
import { balance, spentThisMonth, topUpMinutes } from './ledger.ts';
import { databasePeople, type People } from './plan.ts';

export const apiVersion = '2026-12-16.endive';
export const donePage = cloud.origin + '/billing?done=1';
const cancelledPage = cloud.origin + '/billing?done=0';

export const handledEvents = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.paid',
  'charge.refunded',
] as const satisfies readonly Stripe.WebhookEndpointCreateParams.EnabledEvent[];

export interface Settings {
  stripe?: Stripe;
  /** Everyone may buy. Without it only the testers may, also with real money. */
  onSale: boolean;
  testers: ReadonlySet<string>;
  automaticTax: boolean;
  webhookSecret?: string;
  people(sql: Sql): People;
  now?: () => number;
}

export function settingsFrom(env: NodeJS.ProcessEnv = process.env): Settings {
  const key = env.STRIPE_SECRET_KEY;
  const live = /^(sk|rk)_live_/.test(key ?? '');
  // Real money only ever moves on the production site, never from a preview or a local server.
  if (live && env.VERCEL_ENV !== 'production')
    throw new Error('A live Stripe key works only in production. Use a test key here.');
  return {
    ...(key
      ? { stripe: new Stripe(key, { apiVersion, maxNetworkRetries: 1, timeout: 8000 }) }
      : {}),
    onSale: live && env.BILLING_OPEN === '1',
    testers: new Set((env.BILLING_TESTERS ?? '').split(/[\s,]+/).filter(Boolean)),
    automaticTax: ['1', 'true'].includes(env.STRIPE_AUTOMATIC_TAX ?? ''),
    ...(env.STRIPE_WEBHOOK_SECRET ? { webhookSecret: env.STRIPE_WEBHOOK_SECRET } : {}),
    people: databasePeople,
  };
}

/** With a test key anyone could pay with a test card, so it is never on sale. */
const openFor = (settings: Settings, user: string) =>
  !!settings.stripe && (settings.onSale || settings.testers.has(user));

const idOf = (value: string | { id: string } | null | undefined): string | undefined =>
  typeof value === 'string' ? value : value?.id;

function planOfPrice(price: Stripe.Price): PaidPlan | undefined {
  for (const plan of ['premium', 'ultimate'] as const)
    if (price.lookup_key === offers[plan].lookupKey || price.metadata?.maxelle === plan)
      return plan;
  return undefined;
}

const itemOf = (subscription: Stripe.Subscription) =>
  subscription.items.data.find((item) => planOfPrice(item.price));

const over = new Set(['canceled', 'incomplete_expired']);
/** A late payment keeps the plan while Stripe retries the card. */
const keeps = new Set(['active', 'trialing', 'past_due']);

async function subscriptionsOf(stripe: Stripe, customer: string): Promise<Stripe.Subscription[]> {
  const { data } = await stripe.subscriptions.list({ customer, status: 'all', limit: 100 });
  return data.filter(itemOf);
}

const storedCustomer = async (sql: Sql, user: string): Promise<string | undefined> => {
  const { rows } = await sql.query('select stripe_id from maxelle.customers where user_id = $1', [
    user,
  ]);
  return rows[0] ? String(rows[0].stripe_id) : undefined;
};

async function ensureCustomer(
  settings: Settings,
  stripe: Stripe,
  sql: Sql,
  user: string,
): Promise<string> {
  const held = await storedCustomer(sql, user);
  if (held) {
    const found = await stripe.customers.retrieve(held).catch((error: unknown) => {
      // A customer made with a test key does not exist for the live one.
      if ((error as { code?: unknown }).code === 'resource_missing') return undefined;
      throw error;
    });
    if (found && !found.deleted) return held;
  }
  const email = (await settings.people(sql).read(user))?.email;
  const made = await stripe.customers.create({
    ...(email ? { email } : {}),
    metadata: { user },
  });
  await sql.query(
    held
      ? 'update maxelle.customers set stripe_id = $2 where user_id = $1'
      : 'insert into maxelle.customers (user_id, stripe_id) values ($1, $2) on conflict (user_id) do nothing',
    [user, made.id],
  );
  return (await storedCustomer(sql, user))!;
}

async function priceFor(stripe: Stripe, lookupKey: string): Promise<string> {
  const { data } = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
  if (!data[0]) throw new ServiceError(503, 'This cannot be bought right now.');
  return data[0].id;
}

async function portal(
  stripe: Stripe,
  customer: string,
  flow?: Stripe.BillingPortal.SessionCreateParams.FlowData,
): Promise<{ url: string }> {
  const { data } = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
  const ours = data.find((entry) => entry.metadata?.maxelle === 'portal');
  const { url } = await stripe.billingPortal.sessions.create({
    customer,
    return_url: donePage,
    ...(ours ? { configuration: ours.id } : {}),
    ...(flow ? { flow_data: flow } : {}),
  });
  return { url };
}

/** POST /api/billing: the address of a page on Stripe for the signed-in person. */
export async function billingStep(
  settings: Settings,
  sql: Sql,
  user: string,
  input: unknown,
): Promise<{ url: string }> {
  const { stripe } = settings;
  if (!stripe || !openFor(settings, user))
    throw new ServiceError(403, 'Paid plans are not open yet.');
  const { step, plan } = (typeof input === 'object' && input !== null ? input : {}) as {
    step?: unknown;
    plan?: unknown;
  };
  if (step === 'portal') {
    const customer = await storedCustomer(sql, user);
    if (!customer) throw new ServiceError(404, 'There is nothing to manage yet.');
    return portal(stripe, customer);
  }
  if (
    step !== 'credits' &&
    step !== 'minutes' &&
    !(step === 'checkout' && (plan === 'premium' || plan === 'ultimate'))
  )
    throw new ServiceError(400, 'This request is not valid.');

  const customer = await ensureCustomer(settings, stripe, sql, user);
  const common: Stripe.Checkout.SessionCreateParams = {
    customer,
    client_reference_id: user,
    success_url: donePage,
    cancel_url: cancelledPage,
    ...(settings.automaticTax
      ? { automatic_tax: { enabled: true }, customer_update: { address: 'auto', name: 'auto' } }
      : {}),
  };
  let params: Stripe.Checkout.SessionCreateParams;
  if (step === 'credits')
    params = {
      ...common,
      mode: 'payment',
      line_items: [{ price: await priceFor(stripe, topUp.lookupKey), quantity: 1 }],
      payment_intent_data: { metadata: { maxelle: 'credits', user } },
      invoice_creation: { enabled: true },
    };
  else if (step === 'minutes') {
    if (!callsOpen && !meetingBotsOpen)
      throw new ServiceError(403, 'Maxelle voice is not open yet.');
    params = {
      ...common,
      mode: 'payment',
      line_items: [{ price: await priceFor(stripe, minutesTopUp.lookupKey), quantity: 1 }],
      payment_intent_data: { metadata: { maxelle: 'minutes', user } },
      invoice_creation: { enabled: true },
    };
  } else {
    const wanted = offers[plan as PaidPlan];
    const price = await priceFor(stripe, wanted.lookupKey);
    const current = (await subscriptionsOf(stripe, customer)).find(
      (subscription) => !over.has(subscription.status),
    );
    // Never a second subscription: a change of plan happens on the one there is.
    if (current) {
      const item = itemOf(current)!;
      const changeable =
        (current.status === 'active' || current.status === 'trialing') &&
        !current.cancel_at_period_end &&
        !current.cancel_at &&
        !current.schedule &&
        planOfPrice(item.price) !== plan;
      return portal(
        stripe,
        customer,
        changeable
          ? {
              type: 'subscription_update_confirm',
              subscription_update_confirm: {
                subscription: current.id,
                items: [{ id: item.id, price, quantity: 1 }],
              },
              after_completion: { type: 'redirect', redirect: { return_url: donePage } },
            }
          : undefined,
      );
    }
    // A checkout left open in another tab could otherwise become a second subscription.
    const open = await stripe.checkout.sessions.list({ customer, status: 'open', limit: 100 });
    for (const session of open.data)
      if (session.mode === 'subscription') await stripe.checkout.sessions.expire(session.id);
    params = { ...common, mode: 'subscription', line_items: [{ price, quantity: 1 }] };
  }
  const { url } = await stripe.checkout.sessions.create(params);
  if (!url) throw new ServiceError(502, 'The payment page did not open. Try again.');
  return { url };
}

/** The billing part of GET /api/account. */
export async function billingState(settings: Settings, sql: Sql, user: string): Promise<Billing> {
  const { stripe } = settings;
  const now = (settings.now ?? Date.now)();
  const credits = Math.max(0, await balance(sql, 'models', user, now));
  const spent = await spentThisMonth(sql, 'models', user, now);
  const counted = { credits, ...(spent ? { spent } : {}) };
  if (!stripe) return { open: false, subscribed: false, ...counted };
  const customer = await storedCustomer(sql, user);
  const current = customer
    ? (await subscriptionsOf(stripe, customer)).find(({ status }) => keeps.has(status))
    : undefined;
  const end = current && (current.cancel_at ?? itemOf(current)!.current_period_end);
  const date = end ? new Date(end * 1000).toISOString() : undefined;
  return {
    open: openFor(settings, user),
    subscribed: !!current,
    ...(date
      ? current!.cancel_at_period_end || current!.cancel_at
        ? { endsAt: date }
        : { renewsAt: date }
      : {}),
    ...counted,
  };
}

const rank = (plan: PaidPlan | undefined) => (plan === 'ultimate' ? 2 : plan ? 1 : 0);

/** Writes what the subscriptions say now. A plan granted by hand stays underneath. */
async function syncPlan(
  people: People,
  stripe: Stripe,
  customer: string,
  user: string,
): Promise<void> {
  let bought: PaidPlan | undefined;
  for (const subscription of await subscriptionsOf(stripe, customer)) {
    const plan = planOfPrice(itemOf(subscription)!.price);
    if (keeps.has(subscription.status) && rank(plan) > rank(bought)) bought = plan;
  }
  const person = await people.read(user);
  if (!person || (!person.billing && !bought)) return;
  const hand =
    !person.billing || person.plan !== person.billing.wrote ? person.plan : person.billing.hand;
  const next = rank(hand) > rank(bought) ? hand : bought;
  if (person.billing && next === person.plan && next === person.billing.wrote) return;
  await people.write(user, next ?? null, hand ?? null);
}

async function grant(
  sql: Sql,
  user: string,
  source: string,
  amount: number,
  kind: 'topup' | 'monthly',
  ref?: string,
  expires?: Date,
): Promise<void> {
  await sql.query(
    `insert into maxelle.credits (user_id, source, amount, kind, ref, expires_at)
     values ($1, $2, $3, $4, $5, $6) on conflict (source) do nothing`,
    [user, source, amount, kind, ref ?? null, expires?.toISOString() ?? null],
  );
}

function boughtUntil(): Date | undefined {
  if (boughtCreditsMonths === null) return undefined;
  const until = new Date();
  until.setUTCMonth(until.getUTCMonth() + boughtCreditsMonths);
  return until;
}

/**
 * Ultimate's models for one billing period, once. An upgrade in the middle of a period gets the
 * share it paid for, or switching plans back and forth would mint credits.
 */
async function monthly(
  stripe: Stripe,
  sql: Sql,
  user: string,
  invoice: Stripe.Invoice,
  payment?: string,
): Promise<void> {
  const subscription = idOf(invoice.parent?.subscription_details?.subscription);
  if (invoice.status !== 'paid' || !subscription) return;
  for (const line of invoice.lines.data) {
    const id = idOf(line.pricing?.price_details?.price);
    if (!id || line.amount <= 0) continue;
    const price = await stripe.prices.retrieve(id);
    if (planOfPrice(price) !== 'ultimate' || !price.unit_amount) continue;
    const share = Math.min(1, line.amount / price.unit_amount);
    await grant(
      sql,
      user,
      `models:${subscription}:${line.period.end}`,
      Math.round(offers.ultimate.modelsUsd * dollar * share),
      'monthly',
      payment,
      monthlyCreditsCarryOver ? undefined : new Date(line.period.end * 1000),
    );
  }
}

/** Brings the ledger in line with one payment, whichever of its events arrives first. */
async function settle(stripe: Stripe, sql: Sql, user: string, payment: string): Promise<void> {
  const intent = await stripe.paymentIntents.retrieve(payment, { expand: ['latest_charge'] });
  if (intent.status !== 'succeeded') return;
  if (intent.metadata?.maxelle === 'credits')
    await grant(sql, user, payment, topUp.modelsUsd * dollar, 'topup', payment, boughtUntil());
  else if (intent.metadata?.maxelle === 'minutes') await topUpMinutes(sql, user, payment);
  else {
    const { data } = await stripe.invoicePayments.list({
      payment: { type: 'payment_intent', payment_intent: payment },
      limit: 1,
    });
    const id = idOf(data[0]?.invoice);
    if (id) await monthly(stripe, sql, user, await stripe.invoices.retrieve(id), payment);
  }
  const charge = intent.latest_charge;
  if (typeof charge !== 'object' || !charge?.amount_refunded || !charge.amount) return;
  await sql.query(
    `insert into maxelle.credits (user_id, source, amount, kind, ref, drawn_from)
     select user_id, 'refund:' || $1::text, -round(amount::numeric * $2 / $3)::bigint, 'refund',
       $1::text, source
     from maxelle.credits where ref = $1::text and amount > 0
     on conflict (source) do update set amount = least(credits.amount, excluded.amount)`,
    [payment, charge.amount_refunded, charge.amount],
  );
  await sql.query(
    `insert into maxelle.minutes (user_id, source, amount, kind, ref, drawn_from)
     select user_id, 'refund:' || $1::text, -round(amount::numeric * $2 / $3)::bigint, 'refund',
       $1::text, source
     from maxelle.minutes where ref = $1::text and amount > 0
     on conflict (source) do update set amount = least(minutes.amount, excluded.amount)`,
    [payment, charge.amount_refunded, charge.amount],
  );
}

async function apply(
  settings: Settings,
  stripe: Stripe,
  sql: Sql,
  user: string,
  customer: string,
  event: Stripe.Event,
): Promise<void> {
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const session = event.data.object;
      if (session.mode === 'subscription')
        return syncPlan(settings.people(sql), stripe, customer, user);
      const payment = idOf(session.payment_intent);
      if (session.payment_status === 'paid' && payment) await settle(stripe, sql, user, payment);
      return;
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      return syncPlan(settings.people(sql), stripe, customer, user);
    case 'invoice.paid': {
      const invoice = await stripe.invoices.retrieve(event.data.object.id!);
      if (!invoice.parent?.subscription_details) return;
      const { data } = await stripe.invoicePayments.list({ invoice: invoice.id!, limit: 10 });
      const payment = idOf(data.find(({ status }) => status === 'paid')?.payment.payment_intent);
      if (payment) await settle(stripe, sql, user, payment);
      else await monthly(stripe, sql, user, invoice);
      return syncPlan(settings.people(sql), stripe, customer, user);
    }
    case 'charge.refunded': {
      const payment = idOf(event.data.object.payment_intent);
      if (payment) await settle(stripe, sql, user, payment);
    }
  }
}

const answer = (status: number, body: object) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** POST /api/stripe. Anything but 200 makes Stripe send the event again later. */
export async function webhook(
  settings: Settings,
  request: Request,
  database: <T>(work: (sql: Sql) => Promise<T>) => Promise<T>,
): Promise<Response> {
  const { stripe, webhookSecret } = settings;
  if (!stripe || !webhookSecret) return answer(503, { error: 'Billing is not set up.' });
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(
      await request.text(),
      request.headers.get('stripe-signature') ?? '',
      webhookSecret,
    );
  } catch {
    return answer(400, { error: 'This signature is not valid.' });
  }
  const customer = idOf((event.data.object as { customer?: string | { id: string } }).customer);
  if (!(handledEvents as readonly string[]).includes(event.type) || !customer)
    return answer(200, { ignored: true });
  try {
    return await database(async (sql) => {
      const { rows } = await sql.query(
        'select user_id from maxelle.customers where stripe_id = $1',
        [customer],
      );
      const user = rows[0] ? String(rows[0].user_id) : undefined;
      // Not recorded, so it can be sent again once the person is listed.
      if (!user || (!event.livemode && !settings.testers.has(user)))
        return answer(200, { ignored: true });
      await inTransaction(sql, async () => {
        const fresh = await sql.query(
          'insert into maxelle.billing_events (id) values ($1) on conflict (id) do nothing returning id',
          [event.id],
        );
        if (!fresh.rows.length) return;
        // Events of one person take turns, so an older reading is never written last.
        await sql.query('select 1 from maxelle.customers where stripe_id = $1 for update', [
          customer,
        ]);
        await apply(settings, stripe, sql, user, customer, event);
      });
      return answer(200, { received: true });
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Unknown error');
    return answer(500, { error: 'Something went wrong. Try again.' });
  }
}
