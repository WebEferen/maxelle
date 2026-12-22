import assert from 'node:assert/strict';
import test from 'node:test';
import { isSecretField, looksLasting } from './guard.js';
import { webAddress } from './browser.js';

test('steps that cannot be taken back need a yes, ordinary ones do not', () => {
  for (const name of [
    'Buy now',
    'Place order',
    'Send',
    'Delete file',
    'Kup teraz',
    'Zapłać 20 zł',
    'Wyślij',
    'Usuń',
    'Potwierdź',
    'Accept all cookies',
    'Jetzt kaufen',
  ])
    assert.ok(looksLasting(name), name);
  for (const name of [
    'Search',
    'Next page',
    'Orders overview',
    'Senders',
    'Settings',
    'Szukaj',
    'Kupony',
    'Menu',
    'Undelete help',
    '',
  ])
    assert.ok(!looksLasting(name), name);
});

test('secrets are left to the person', () => {
  assert.ok(isSecretField('password', ''));
  assert.ok(isSecretField('textbox', 'Card number'));
  assert.ok(isSecretField('textbox', 'Hasło'));
  assert.ok(isSecretField('textbox', '', 'cc-csc'));
  assert.ok(isSecretField('textbox', 'Code', 'one-time-code'));
  assert.ok(!isSecretField('textbox', 'City'));
});

test('only web addresses open', () => {
  assert.equal(webAddress('example.com/a'), 'https://example.com/a');
  assert.equal(webAddress('localhost:3000'), 'https://localhost:3000/');
  for (const bad of [
    'file:///etc/passwd',
    'javascript:alert(1)',
    'chrome://settings',
    'data:text/html,x',
    'https://a:b@c.d',
  ])
    assert.throws(() => webAddress(bad), Error, bad);
});
