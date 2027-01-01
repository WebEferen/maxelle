import test from 'node:test';
import assert from 'node:assert/strict';
import { systemAccess } from './views/access.js';

const phone = { places: 0, syncing: false };

test('the browser preview says system permissions belong to the desktop app', () => {
  const html = systemAccess({ platform: '', permissions: [] }, phone.places, phone.syncing, false);
  assert.match(html, /System permissions show up here in the desktop app\./);
  assert.match(html, /Places from your phone/);
});

test('the desktop app with no listed permissions uses copy that fits being in the app', () => {
  const linux = systemAccess(
    { platform: 'linux', permissions: [] },
    phone.places,
    phone.syncing,
    true,
  );
  assert.match(linux, /No additional system permissions are required on this computer\./);
  assert.doesNotMatch(linux, /show up here in the desktop app/);
  assert.match(linux, /Places from your phone/);
});

test('known system permissions still list each one with its state', () => {
  const html = systemAccess(
    {
      platform: 'macos',
      permissions: [
        { id: 'microphone', state: 'ask' },
        { id: 'notifications', state: 'granted' },
      ],
    },
    phone.places,
    phone.syncing,
    true,
  );
  assert.match(html, /Microphone/);
  assert.match(html, /Notifications/);
  assert.doesNotMatch(html, /No additional system permissions/);
});
