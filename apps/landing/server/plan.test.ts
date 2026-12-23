import test from 'node:test';
import assert from 'node:assert/strict';
import { clerkPeople, planFor } from './plan.js';

test('the plan comes from the account, and a failure says nothing instead of Basic', async () => {
  const asked: string[] = [];
  const answer = (body: unknown, status = 200) =>
    ((url: string) => {
      asked.push(url);
      return Promise.resolve(Response.json(body, { status }));
    }) as typeof fetch;
  assert.equal(
    await planFor('user_1', 'key', answer({ public_metadata: { plan: 'premium' } })),
    'premium',
  );
  assert.equal(await planFor('user_1', 'key', answer({ public_metadata: {} })), 'basic');
  assert.equal(await planFor('user_1', 'key', answer({ public_metadata: { plan: 'x' } })), 'basic');
  assert.equal(await planFor('user_1', 'key', answer({}, 500)), undefined);
  assert.equal(await planFor('user_1', '', answer({})), undefined);
  assert.equal(
    await planFor('user_1', 'key', () => Promise.reject(new Error('offline'))),
    undefined,
  );
  await planFor('../a', 'key', answer({}));
  assert.equal(asked.at(-1), 'https://api.clerk.com/v1/users/..%2Fa');
});

test('billing reads the person and writes both kinds of metadata', async () => {
  const sent: [string, string | undefined, unknown][] = [];
  const people = clerkPeople('key', ((url: string, init: RequestInit) => {
    sent.push([url, init.method, init.body && JSON.parse(String(init.body))]);
    return Promise.resolve(
      Response.json(
        {
          public_metadata: { plan: 'premium' },
          private_metadata: { billing: { wrote: 'premium' } },
          primary_email_address_id: 'e2',
          email_addresses: [
            { id: 'e1', email_address: 'old@example.com' },
            { id: 'e2', email_address: 'ann@example.com' },
          ],
        },
        { status: url.includes('gone') ? 404 : url.includes('down') ? 500 : 200 },
      ),
    );
  }) as typeof fetch);
  assert.deepEqual(await people.read('user_1'), {
    plan: 'premium',
    billing: { wrote: 'premium' },
    email: 'ann@example.com',
  });
  assert.equal(await people.read('gone'), undefined);
  await assert.rejects(people.read('down'));
  await people.write('user_1', null, null);
  assert.deepEqual(sent.at(-1), [
    'https://api.clerk.com/v1/users/user_1/metadata',
    'PATCH',
    { public_metadata: { plan: null }, private_metadata: { billing: { wrote: null, hand: null } } },
  ]);
});
