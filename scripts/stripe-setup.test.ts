import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Stripe from 'stripe';
import { checkKey, setUp } from './stripe-setup.js';

type Made = Record<string, unknown> & { id: string };

function fakeStripe() {
  const kept = {
    products: [] as Made[],
    prices: [] as Made[],
    configurations: [] as Made[],
    endpoints: [] as Made[],
  };
  const keep = (list: Made[], value: object) => {
    const made = { id: 'id_' + list.length, ...value } as Made;
    list.push(made);
    return Promise.resolve(made);
  };
  const change = (list: Made[], id: string, value: object) =>
    Promise.resolve(Object.assign(list.find((entry) => entry.id === id)!, value));
  const stripe = {
    products: {
      update: (id: string, value: object) =>
        kept.products.some((entry) => entry.id === id)
          ? change(kept.products, id, value)
          : Promise.reject(Object.assign(new Error('none'), { code: 'resource_missing' })),
      create: (value: object) => keep(kept.products, value),
    },
    prices: {
      list: ({ lookup_keys }: { lookup_keys: string[] }) =>
        Promise.resolve({
          data: kept.prices.filter((entry) => lookup_keys.includes(String(entry.lookup_key))),
        }),
      create: (value: object) => keep(kept.prices, value),
    },
    billingPortal: {
      configurations: {
        list: () => Promise.resolve({ data: kept.configurations }),
        create: (value: object) => keep(kept.configurations, value),
        update: (id: string, value: object) => change(kept.configurations, id, value),
      },
    },
    webhookEndpoints: {
      list: () => Promise.resolve({ data: kept.endpoints }),
      create: async (value: object) => ({
        ...(await keep(kept.endpoints, value)),
        secret: 'whsec_shown_once',
      }),
      update: (id: string, value: object) => change(kept.endpoints, id, value),
    },
  };
  return { stripe: stripe as unknown as Stripe, kept };
}

test('setting up twice makes everything once, and the secret only reaches the file', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'stripe-setup-'));
  const file = join(folder, 'secret');
  const { stripe, kept } = fakeStripe();
  const first = await setUp(stripe, file);
  assert.equal(await readFile(file, 'utf8'), 'whsec_shown_once');
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  const second = await setUp(stripe, file);
  assert.ok(![...first, ...second].join().includes('whsec_'));
  assert.deepEqual(
    Object.values(kept).map((list) => list.length),
    [4, 4, 1, 1],
  );
  assert.deepEqual(
    kept.prices.map(({ lookup_key, unit_amount, tax_behavior }) => [
      lookup_key,
      unit_amount,
      tax_behavior,
    ]),
    [
      ['maxelle_premium_monthly', 2000, 'inclusive'],
      ['maxelle_ultimate_monthly', 3900, 'inclusive'],
      ['maxelle_credits_10', 1000, 'inclusive'],
      ['maxelle_minutes_10', 1000, 'inclusive'],
    ],
  );
  for (const { description, images, statement_descriptor } of kept.products) {
    assert.ok(description);
    assert.deepEqual(images, ['https://maxelle.ai/icon-512.png']);
    assert.ok(String(statement_descriptor ?? '').length <= 22);
  }
  assert.equal(kept.endpoints[0]!.url, 'https://maxelle.ai/api/stripe');
  assert.equal((kept.endpoints[0]!.enabled_events as string[]).length, 7);
  // An existing file is never overwritten, and then no endpoint is made either.
  const fresh = fakeStripe();
  await assert.rejects(setUp(fresh.stripe, file), { code: 'EEXIST' });
  assert.equal(fresh.kept.endpoints.length, 0);
  await rm(folder, { recursive: true, force: true });
});

test('a live key has to be asked for', () => {
  assert.throws(() => checkKey('sk_live_x', []));
  assert.throws(() => checkKey('rk_live_x', []));
  assert.throws(() => checkKey(undefined, []));
  assert.equal(checkKey('sk_live_x', ['--live']), 'sk_live_x');
  assert.equal(checkKey('sk_test_x', []), 'sk_test_x');
});
