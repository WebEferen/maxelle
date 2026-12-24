import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkspace } from '@maxelle/core';
import { planPanel, premiumDialog } from './views/plan.js';
import { settingsView } from './views/settings.js';
import { voiceSection, type VoiceSetting } from './views/voice-settings.js';
import { callsOpen } from '../../../packages/sync/plan.js';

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
