import test from 'node:test';
import assert from 'node:assert/strict';
import { planFor } from './plan.js';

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
