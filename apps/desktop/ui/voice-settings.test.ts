import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createWorkspace } from '@maxelle/core';
import { planPanel, premiumDialog } from './views/plan.js';
import { settingsView } from './views/settings.js';
import { voiceSection, type VoiceSetting } from './views/voice-settings.js';
import { callsOpen, meetingBotsOpen } from '../../../packages/sync/plan.js';
import { withMetering } from '../../landing/server/metering.js';

const paid: VoiceSetting = {
  choice: 'maxelle',
  signedIn: true,
  plan: 'premium',
  billing: { open: true, subscribed: true, credits: 0 },
};
const offered = /maxelle voice|minutes|billing-minutes/i;

test('while calls are closed, neither Settings nor the plan texts offer Maxelle voice', () => {
  assert.equal(callsOpen, false);
  const view = { state: 'on', plan: 'premium', billing: paid.billing } as never;
  for (const plan of ['basic', 'premium', 'ultimate'] as const)
    assert.equal(voiceSection({ ...paid, plan }), '');
  assert.doesNotMatch(planPanel(view), offered);
  assert.doesNotMatch(premiumDialog(view), offered);
  const settings = settingsView(createWorkspace(), {
    native: true,
    statuses: undefined,
    models: new Map(),
    hasKey: false,
  });
  assert.doesNotMatch(settings, /set-voice|data-id="voice"|maxelle voice/i);
});

test('while bots are closed, no plan text offers one and the account does not report one', async () => {
  assert.equal(meetingBotsOpen, false);
  const view = { state: 'on', plan: 'premium', billing: paid.billing } as never;
  const offers = /join(s|ing)? (your |a |the )?(meeting|call)|\bbot\b|send maxelle in/i;
  assert.doesNotMatch(planPanel(view), offers);
  assert.doesNotMatch(premiumDialog(view), offers);
  for (const file of ['pages.ts', 'questions.ts', 'index.html'])
    assert.doesNotMatch(readFileSync(site(file), 'utf8'), offers, file);
  const sql = { query: async () => ({ rows: [] }) };
  const told = await withMetering(sql, 'ann', 'premium', paid.billing!);
  assert.equal(told.meetingBot, undefined);
  assert.equal(told.minutes, undefined);
});

/** A source file of the site, found from where the tests run. */
const site = (name: string) => new URL('../../../../apps/landing/' + name, import.meta.url);

test('once calls are open, minutes, their renewal and more of them are offered', () => {
  const minutes = { used: 12, included: 100 };
  const open = voiceSection(
    { ...paid, billing: { ...paid.billing!, minutes } },
    new Date('2026-12-24T12:00:00Z'),
    true,
  );
  assert.match(open, /88 of 100 minutes/);
  assert.match(open, /renew on January 1/);
  assert.match(open, /billing-minutes/);
  assert.doesNotMatch(
    voiceSection({ ...paid, plan: 'basic' }, new Date(), true),
    /billing-minutes/,
  );
});
