import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import Stripe from 'stripe';
import { dollar, type PaidPlan } from '../../../packages/sync/plan.js';
import { removeAccount, type Sql } from '../../../packages/sync/service.js';
import { billingState, billingStep, settingsFrom, webhook, type Settings } from './billing.js';
import type { Person } from './plan.js';
import { schema } from '../../../packages/sync/testing.js';

const secret = 'whsec_test';
const signer = new Stripe('sk_test_fake').webhooks;

const prices: Record<string, { lookup_key: string; unit_amount: number }> = {
  price_premium: { lookup_key: 'maxelle_premium_monthly', unit_amount: 2000 },
  price_ultimate: { lookup_key: 'maxelle_ultimate_monthly', unit_amount: 3900 },
  price_credits: { lookup_key: 'maxelle_credits_10', unit_amount: 1000 },
  price_minutes: { lookup_key: 'maxelle_minutes_10', unit_amount: 1000 },
};
const priceOf = (id: string) => ({ id, metadata: {}, ...prices[id]! });
const periodEnd = 1_800_000_000;

/** Stripe and the accounts as one stand-in, holding what the real ones would hold now. */
async function world({ live = false } = {}) {
  const db = new PGlite();
  await db.exec(schema);
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  const subscriptions: Record<string, unknown>[] = [];
  const intents = new Map<string, Record<string, unknown>>();
  const invoices = new Map<string, Record<string, unknown>>();
  const invoiceOf = new Map<string, string>();
  const customers = new Set<string>();
  const checkouts: Stripe.Checkout.SessionCreateParams[] = [];
  const portals: Stripe.BillingPortal.SessionCreateParams[] = [];
  const open: { id: string; mode: string }[] = [];
  const expired: string[] = [];
  const people = new Map<string, Person>();
  const writes: unknown[] = [];
  let peopleDown = false;

  const stripe = {
    webhooks: signer,
    customers: {
      create: () => {
        const id = 'cus_' + (customers.size + 1);
        customers.add(id);
        return Promise.resolve({ id });
      },
      retrieve: (id: string) =>
        customers.has(id)
          ? Promise.resolve({ id })
          : Promise.reject(Object.assign(new Error('gone'), { code: 'resource_missing' })),
    },
    subscriptions: {
      list: ({ customer }: { customer: string }) =>
        Promise.resolve({ data: subscriptions.filter((entry) => entry.customer === customer) }),
    },
    prices: {
      list: ({ lookup_keys }: { lookup_keys: string[] }) =>
        Promise.resolve({
          data: Object.keys(prices)
            .filter((id) => lookup_keys.includes(prices[id]!.lookup_key))
            .map(priceOf),
        }),
      retrieve: (id: string) => Promise.resolve(priceOf(id)),
    },
    checkout: {
      sessions: {
        create: (params: Stripe.Checkout.SessionCreateParams) => {
          checkouts.push(params);
          open.push({ id: 'cs_' + checkouts.length, mode: params.mode! });
          return Promise.resolve({ url: 'https://checkout.stripe.com/c/' + checkouts.length });
        },
        list: () => Promise.resolve({ data: [...open] }),
        expire: (id: string) => {
          expired.push(id);
          open.splice(
            open.findIndex((entry) => entry.id === id),
            1,
          );
          return Promise.resolve({});
        },
      },
    },
    billingPortal: {
      configurations: {
        list: () => Promise.resolve({ data: [{ id: 'bpc_1', metadata: { maxelle: 'portal' } }] }),
      },
      sessions: {
        create: (params: Stripe.BillingPortal.SessionCreateParams) => {
          portals.push(params);
          return Promise.resolve({ url: 'https://billing.stripe.com/p/' + portals.length });
        },
      },
    },
    paymentIntents: { retrieve: (id: string) => Promise.resolve(intents.get(id)) },
    invoices: { retrieve: (id: string) => Promise.resolve(invoices.get(id)) },
    invoicePayments: {
      list: (query: { invoice?: string; payment?: { payment_intent: string } }) => {
        const found = [...invoiceOf].filter(([payment, invoice]) =>
          query.invoice ? invoice === query.invoice : payment === query.payment!.payment_intent,
        );
        return Promise.resolve({
          data: found.map(([payment, invoice]) => ({
            invoice,
            status: 'paid',
            payment: { payment_intent: payment },
          })),
        });
      },
    },
  };

  const settings: Settings = {
    stripe: stripe as unknown as Stripe,
    onSale: live,
    testers: new Set(['ann']),
    automaticTax: false,
    webhookSecret: secret,
    now: () => (periodEnd - 3600) * 1000,
    people: () => ({
      read: (user) => Promise.resolve(structuredClone(people.get(user) ?? {})),
      write: (user, plan, hand) => {
        if (peopleDown) return Promise.reject(new Error('The database is down'));
        writes.push([user, plan, hand]);
        people.set(user, {
          ...(plan ? { plan } : {}),
          billing: { ...(plan ? { wrote: plan } : {}), ...(hand ? { hand } : {}) },
        });
        return Promise.resolve();
      },
    }),
  };

  let count = 0;
  const deliver = async (
    type: string,
    object: object,
    { id = 'evt_' + ++count, signedWith = secret, livemode = live } = {},
  ) => {
    const payload = JSON.stringify({ id, type, livemode, data: { object } });
    const response = await webhook(
      settings,
      new Request('https://maxelle.ai/api/stripe', {
        method: 'POST',
        body: payload,
        headers: {
          'stripe-signature': signer.generateTestHeaderString({ payload, secret: signedWith }),
        },
      }),
      (work) => work(sql),
    );
    return response.status;
  };

  const step = (user: string, body: object) => billingStep(settings, sql, user, body);
  /** A person who has been to Checkout once. */
  const customerOf = async (user: string) => {
    await step(user, { step: 'credits' });
    const { rows } = await sql.query('select stripe_id from maxelle.customers where user_id = $1', [
      user,
    ]);
    return String(rows[0]!.stripe_id);
  };
  const subscribe = (customer: string, plan: PaidPlan, status = 'active', extra = {}) => {
    const entry = {
      id: 'sub_' + (subscriptions.length + 1),
      customer,
      status,
      cancel_at_period_end: false,
      cancel_at: null,
      schedule: null,
      items: {
        data: [
          {
            id: 'si_' + (subscriptions.length + 1),
            price: priceOf('price_' + plan),
            current_period_end: periodEnd,
          },
        ],
      },
      ...extra,
    };
    subscriptions.push(entry);
    return entry;
  };
  const pay = (customer: string, id: string, metadata: object = {}, amount = 1000) => {
    intents.set(id, {
      id,
      status: 'succeeded',
      metadata,
      latest_charge: { amount, amount_refunded: 0 },
    });
    return { customer, payment_intent: id, mode: 'payment', payment_status: 'paid' };
  };
  const refund = (id: string, amount_refunded: number) => {
    const charge = intents.get(id)!.latest_charge as { amount_refunded: number };
    charge.amount_refunded = amount_refunded;
  };
  const bill = (
    customer: string,
    id: string,
    { payment = 'pi_' + id, price = 'price_ultimate', amount = 3900, end = periodEnd } = {},
  ) => {
    invoices.set(id, {
      id,
      customer,
      status: 'paid',
      parent: { subscription_details: { subscription: 'sub_1' } },
      lines: { data: [{ amount, period: { end }, pricing: { price_details: { price } } }] },
    });
    invoiceOf.set(payment, id);
    pay(customer, payment, {}, amount);
    return { id, customer };
  };
  const balance = async (user = 'ann') =>
    Number(
      (
        await sql.query(
          'select coalesce(sum(amount), 0) as n from maxelle.credits where user_id = $1',
          [user],
        )
      ).rows[0]!.n,
    ) / dollar;
  const recorded = async () =>
    (await sql.query('select id from maxelle.billing_events')).rows.map((row) => String(row.id));

  return {
    sql,
    settings,
    people,
    writes,
    checkouts,
    portals,
    expired,
    customers,
    subscriptions,
    deliver,
    step,
    customerOf,
    subscribe,
    pay,
    refund,
    bill,
    balance,
    recorded,
    peopleFail: (down: boolean) => (peopleDown = down),
  };
}

const completed = 'checkout.session.completed';
const updated = 'customer.subscription.updated';

test('a request with a wrong signature changes nothing', async () => {
  const w = await world();
  const customer = await w.customerOf('ann');
  const session = w.pay(customer, 'pi_1', { maxelle: 'credits' });
  assert.equal(await w.deliver(completed, session, { signedWith: 'whsec_other' }), 400);
  assert.equal(await w.balance(), 0);
  assert.deepEqual(await w.recorded(), []);
});

test('a top-up is counted once, however often and however it is announced', async () => {
  const w = await world();
  const customer = await w.customerOf('ann');
  const session = w.pay(customer, 'pi_1', { maxelle: 'credits' });
  await w.deliver(completed, { ...session, payment_status: 'unpaid' });
  assert.equal(await w.balance(), 0);
  await w.deliver(completed, session, { id: 'evt_a' });
  await w.deliver(completed, session, { id: 'evt_a' });
  await w.deliver('checkout.session.async_payment_succeeded', session);
  assert.equal(await w.balance(), 6);
});

test('bought minutes are added once and taken back by a refund', async () => {
  const w = await world();
  const customer = await w.customerOf('ann');
  const session = w.pay(customer, 'pi_1', { maxelle: 'minutes' });
  await w.deliver(completed, session);
  await w.deliver('checkout.session.async_payment_succeeded', session);
  const minutes = async () =>
    Number(
      (await w.sql.query('select coalesce(sum(amount), 0) as n from maxelle.minutes')).rows[0]!.n,
    );
  assert.equal(await minutes(), 200);
  w.refund('pi_1', 500);
  await w.deliver('charge.refunded', { customer, payment_intent: 'pi_1' });
  assert.equal(await minutes(), 100);
  assert.equal(await w.balance(), 0);
});

test('a refund takes credits back, also when it arrives first', async () => {
  const w = await world();
  const customer = await w.customerOf('ann');
  const session = w.pay(customer, 'pi_1', { maxelle: 'credits' });
  await w.deliver(completed, session);
  w.refund('pi_1', 500);
  const charge = { customer, payment_intent: 'pi_1' };
  await w.deliver('charge.refunded', charge);
  await w.deliver('charge.refunded', charge);
  assert.equal(await w.balance(), 3);
  w.refund('pi_1', 1000);
  await w.deliver('charge.refunded', charge);
  assert.equal(await w.balance(), 0);

  const late = w.pay(customer, 'pi_2', { maxelle: 'credits' });
  w.refund('pi_2', 1000);
  await w.deliver('charge.refunded', { customer, payment_intent: 'pi_2' });
  await w.deliver(completed, late);
  assert.equal(await w.balance(), 0);
});

test('the plan follows the subscription as it is now, not as an event described it', async () => {
  const w = await world();
  const customer = await w.customerOf('ann');
  const subscription = w.subscribe(customer, 'premium');
  await w.deliver(updated, { customer });
  assert.equal(w.people.get('ann')!.plan, 'premium');
  subscription.status = 'past_due';
  await w.deliver(updated, { customer });
  assert.equal(w.people.get('ann')!.plan, 'premium');
  for (const status of ['canceled', 'unpaid', 'incomplete_expired']) {
    subscription.status = 'active';
    await w.deliver(updated, { customer });
    subscription.status = status;
    await w.deliver('customer.subscription.deleted', { customer });
    assert.equal(w.people.get('ann')!.plan, undefined, status);
    // The older event arrives after the newer one.
    await w.deliver('customer.subscription.created', { customer, status: 'active' });
    assert.equal(w.people.get('ann')!.plan, undefined, status);
  }
});

test('a plan granted by hand is never lost to Stripe', async () => {
  const w = await world();
  const customer = await w.customerOf('ann');
  w.people.set('ann', { plan: 'ultimate' });
  const subscription = w.subscribe(customer, 'premium', 'incomplete_expired');
  await w.deliver(updated, { customer });
  assert.deepEqual(w.writes, []);
  subscription.status = 'active';
  await w.deliver(updated, { customer });
  assert.equal(w.people.get('ann')!.plan, 'ultimate');
  subscription.status = 'canceled';
  await w.deliver(updated, { customer });
  assert.equal(w.people.get('ann')!.plan, 'ultimate');

  w.people.set('ann', { plan: 'premium' });
  subscription.status = 'active';
  await w.deliver(updated, { customer });
  w.subscribe(customer, 'ultimate');
  await w.deliver(updated, { customer });
  assert.equal(w.people.get('ann')!.plan, 'ultimate');
  for (const entry of w.subscriptions) entry.status = 'canceled';
  await w.deliver(updated, { customer });
  assert.equal(w.people.get('ann')!.plan, 'premium');
});

test('when the plan cannot be written, Stripe is asked to send the event again', async () => {
  const w = await world();
  const customer = await w.customerOf('ann');
  w.subscribe(customer, 'premium');
  w.peopleFail(true);
  assert.equal(await w.deliver(updated, { customer }, { id: 'evt_x' }), 500);
  assert.deepEqual(await w.recorded(), []);
  w.peopleFail(false);
  assert.equal(await w.deliver(updated, { customer }, { id: 'evt_x' }), 200);
  assert.equal(w.people.get('ann')!.plan, 'premium');
  assert.deepEqual(await w.recorded(), ['evt_x']);
});

test('Ultimate brings its models once a period, and an upgrade brings the share it paid for', async () => {
  const w = await world();
  const customer = await w.customerOf('ann');
  w.subscribe(customer, 'ultimate');
  const first = w.bill(customer, 'in_1');
  await w.deliver('invoice.paid', first);
  await w.deliver('invoice.paid', first);
  assert.equal(await w.balance(), 7);
  assert.equal(w.people.get('ann')!.plan, 'ultimate');
  await w.deliver('invoice.paid', w.bill(customer, 'in_2', { amount: 1950 }));
  assert.equal(await w.balance(), 7);
  await w.deliver('invoice.paid', w.bill(customer, 'in_3', { amount: 1950, end: periodEnd + 1 }));
  assert.equal(await w.balance(), 10.5);
  await w.deliver(
    'invoice.paid',
    w.bill(customer, 'in_4', { price: 'price_premium', amount: 2000, end: periodEnd + 2 }),
  );
  assert.equal(await w.balance(), 10.5);
  w.refund('pi_in_1', 3900);
  await w.deliver('charge.refunded', { customer, payment_intent: 'pi_in_1' });
  assert.equal(await w.balance(), 3.5);
});

test('a second checkout changes the subscription there is instead of adding one', async () => {
  const w = await world();
  await w.step('ann', { step: 'checkout', plan: 'premium' });
  await w.step('ann', { step: 'checkout', plan: 'premium' });
  assert.deepEqual(w.expired, ['cs_1']);
  assert.equal(w.customers.size, 1);
  const subscription = w.subscribe('cus_1', 'premium');
  const { url } = await w.step('ann', { step: 'checkout', plan: 'ultimate' });
  assert.match(url, /^https:\/\/billing\.stripe\.com\//);
  assert.equal(w.checkouts.length, 2);
  assert.equal(w.portals[0]!.configuration, 'bpc_1');
  assert.deepEqual(w.portals[0]!.flow_data?.subscription_update_confirm, {
    subscription: subscription.id,
    items: [{ id: 'si_1', price: 'price_ultimate', quantity: 1 }],
  });
  await w.step('ann', { step: 'checkout', plan: 'premium' });
  assert.equal(w.portals[1]!.flow_data, undefined);
  subscription.status = 'past_due';
  await w.step('ann', { step: 'checkout', plan: 'ultimate' });
  assert.equal(w.portals[2]!.flow_data, undefined);
  assert.equal(w.checkouts.length, 2);
  await assert.rejects(w.step('ann', { step: 'checkout', plan: 'basic' }), { status: 400 });
});

test('with a test key only listed testers can pay or be changed', async () => {
  const w = await world();
  await assert.rejects(w.step('bob', { step: 'credits' }), { status: 403 });
  await assert.rejects(w.step('bob', { step: 'checkout', plan: 'premium' }), { status: 403 });
  assert.equal((await billingState(w.settings, w.sql, 'bob')).open, false);
  assert.equal((await billingState(w.settings, w.sql, 'ann')).open, true);

  const customer = await w.customerOf('ann');
  w.settings.testers = new Set();
  w.subscribe(customer, 'premium');
  assert.equal(await w.deliver(updated, { customer }), 200);
  assert.deepEqual([w.writes, await w.recorded()], [[], []]);
  w.settings.onSale = true;
  assert.equal((await billingState(w.settings, w.sql, 'bob')).open, true);
  await w.deliver(updated, { customer }, { livemode: true });
  assert.equal(w.people.get('ann')!.plan, 'premium');
  const { stripe: _, ...without } = w.settings;
  assert.equal((await billingState(without, w.sql, 'ann')).open, false);
});

test('the account shows dates and credits, and a purchase outlives the synced copy', async () => {
  const w = await world();
  const customer = await w.customerOf('ann');
  const subscription = w.subscribe(customer, 'premium');
  await w.deliver(completed, w.pay(customer, 'pi_1', { maxelle: 'credits' }));
  await removeAccount(w.sql, 'ann');
  const date = new Date(periodEnd * 1000).toISOString();
  assert.deepEqual(await billingState(w.settings, w.sql, 'ann'), {
    open: true,
    subscribed: true,
    renewsAt: date,
    credits: 6 * dollar,
  });
  subscription.cancel_at_period_end = true;
  assert.equal((await billingState(w.settings, w.sql, 'ann')).endsAt, date);
});

test('a customer made with a test key is replaced once it does not exist', async () => {
  const w = await world();
  await w.customerOf('ann');
  w.customers.clear();
  w.customers.add('cus_other');
  assert.equal(await w.customerOf('ann'), 'cus_2');
});

test('a live key works only in production and does not open the sale', () => {
  const live = { STRIPE_SECRET_KEY: 'sk_live_x', BILLING_OPEN: '1' };
  for (const VERCEL_ENV of [undefined, 'preview', 'development'])
    assert.throws(() => settingsFrom({ ...live, VERCEL_ENV }), /only in production/);
  assert.equal(settingsFrom({ ...live, VERCEL_ENV: 'production' }).onSale, true);
  assert.equal(
    settingsFrom({ STRIPE_SECRET_KEY: 'sk_live_x', VERCEL_ENV: 'production' }).onSale,
    false,
  );
  assert.equal(settingsFrom({ STRIPE_SECRET_KEY: 'sk_test_x', BILLING_OPEN: '1' }).onSale, false);
});
