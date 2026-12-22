import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { cloud } from '../../../packages/sync/cloud.js';
import { userOf } from './identity.js';

test('only a valid token of the app or the website signs someone in', async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const stranger = await generateKeyPair('RS256');
  const token = (claims: Record<string, unknown>, key = privateKey, exp = '5m') =>
    new SignJWT({ iss: cloud.issuer, sub: 'user_1', ...claims })
      .setProtectedHeader({ alg: 'RS256' })
      .setExpirationTime(exp)
      .sign(key);
  const user = (value: string) => userOf('Bearer ' + value, () => Promise.resolve(publicKey));
  assert.equal(await user(await token({ client_id: cloud.desktopClient })), 'user_1');
  assert.equal(await user(await token({ client_id: cloud.mobileClient })), 'user_1');
  assert.equal(await user(await token({ azp: cloud.origin })), 'user_1');
  const refused = [
    token({}),
    token({ client_id: '' }),
    token({ client_id: 'another-app' }),
    token({ client_id: 'another-app', azp: cloud.origin }),
    token({ azp: 'https://evil.example' }),
    token({ client_id: cloud.desktopClient, iss: 'https://evil.example' }),
    token({ client_id: cloud.desktopClient }, stranger.privateKey),
    token({ client_id: cloud.desktopClient }, privateKey, '-5m'),
  ];
  for (const wrong of refused) await assert.rejects(user(await wrong), { status: 401 });
  await assert.rejects(
    userOf(null, () => Promise.resolve(publicKey)),
    { status: 401 },
  );
});
