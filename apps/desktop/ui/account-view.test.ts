import test from 'node:test';
import assert from 'node:assert/strict';
import type { CloudView } from './cloud-sync.js';
import { accountSection } from './views/account.js';

const off: CloudView = {
  state: 'off',
  label: '',
  error: '',
  keys: true,
  plan: 'basic',
  syncing: false,
  last: '',
};
const now = new Date('2026-01-01T00:00:00Z');
const waiting = { ...off, mail: { email: 'a<b@c.pl', resendAt: now.getTime() + 1 } };

test('while the email sign-in is off only Google and GitHub are offered', () => {
  for (const view of [off, waiting]) {
    const html = accountSection(view, now, false);
    assert.match(html, /Continue with Google/);
    assert.match(html, /Continue with GitHub/);
    assert.doesNotMatch(html, /email|<form|<input/i);
  }
});

test('with email on there is one field for the address, then one for the code', () => {
  assert.match(accountSection(off, now, true), /id="cloud-email-form"/);
  const code = accountSection({ ...waiting, error: 'Wrong.' }, now, true);
  assert.match(code, /autocomplete="one-time-code"/);
  assert.match(code, /inputmode="numeric"/);
  assert.match(code, /role="alert">Wrong\./);
  assert.match(code, /a&lt;b@c\.pl/);
  assert.match(code, /data-action="cloud-resend"[^>]*disabled/);
  assert.doesNotMatch(code, /Continue with Google/);
  const later = accountSection(waiting, new Date(now.getTime() + 2), true);
  assert.doesNotMatch(later, /data-action="cloud-resend"[^>]*disabled/);
});

test('working in the cloud is offered only with a plan, starts off and says what it means', () => {
  const on: CloudView = { ...off, state: 'on', label: 'ann', plan: 'premium' };
  const html = (view: CloudView) => accountSection(view, now, false);
  assert.doesNotMatch(html(on), /cloud-work/);
  assert.doesNotMatch(html({ ...on, plan: 'basic', work: { on: false } }), /cloud-work/);
  const offered = html({ ...on, work: { on: false } });
  assert.match(offered, /cloud-work/);
  assert.match(offered, /Off unless you turn it on/);
  assert.match(offered, /can be read on that computer while it works/);
  assert.match(offered, /Turning this off deletes the code/);
});
