import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkspace } from '@maxelle/core';
import { activityPage } from './views/activity.js';
import { Assistant } from './assistant.js';
import { daysSection, monthSection, type MonthUsage } from './views/usage.js';

const month: MonthUsage = { plan: 'premium', signedIn: true, computerSeconds: -1 };
const billing = { open: false, subscribed: false, credits: 0 };

test('Basic has nothing measured, only one line about Premium', () => {
  const html = monthSection({ plan: 'basic', signedIn: false, computerSeconds: -1, billing });
  assert.doesNotMatch(html, /This month|\$|use-meter|billing-/);
  assert.equal(html.match(/data-action="premium"/g)?.length, 1);
});

test('hours of the cloud computer show once the service said', () => {
  assert.match(monthSection(month), /30 hours a month in your plan\./);
  assert.doesNotMatch(monthSection(month), /use-meter|used/);
  const html = monthSection({ ...month, computerSeconds: 17.5 * 3600 });
  assert.match(html, /17 h 30 min left this month\. 12 h 30 min of 30 h used\./);
  assert.match(html, /width:41\.7%/);
});

test('credits are offered only while billing is open', () => {
  assert.doesNotMatch(monthSection({ ...month, billing }), /Model credits|billing-credits/);
  const closed = monthSection({ ...month, billing: { ...billing, credits: 2_500_000 } });
  assert.match(closed, /\$2\.50 left\./);
  assert.doesNotMatch(closed, /billing-credits/);
  const open = monthSection({ ...month, plan: 'ultimate', billing: { ...billing, open: true } });
  assert.match(open, /\$0\.00 left\. Ultimate adds \$7 a month\./);
  assert.match(open, /data-action="billing-credits"/);
});

test('minutes show only once the cloud view carries them', () => {
  assert.doesNotMatch(monthSection(month), /minutes/i);
  const html = monthSection({ ...month, minutes: { used: 40, included: 100 } });
  assert.match(html, /40 of 100 used/);
  assert.match(html, /width:40\.0%/);
});

test('the days live in Settings and no longer on Activity', () => {
  const state = createWorkspace();
  assert.match(daysSection(state, new Date()), /Your days with Maxelle[\s\S]*role="img"/);
  const activity = activityPage(
    state,
    new Assistant({ current: () => state, commit: async () => {} }),
  );
  assert.doesNotMatch(activity, /Your days with Maxelle/);
});

test('the month’s use of credits, with a word at four fifths and at the end', () => {
  const show = (credits: number, spent: number) =>
    monthSection({ ...month, plan: 'ultimate', billing: { ...billing, credits, spent } });
  assert.match(show(5_000_000, 1_000_000), /\$1\.00 used on Maxelle models this month\./);
  assert.doesNotMatch(show(5_000_000, 1_000_000), /used up/);
  assert.match(show(1_000_000, 4_000_000), /Almost used up\./);
  assert.match(show(5000, 7_000_000), /All used up\. Your own key or plan still works\./);
});

test('the computer warns at four fifths and at the end', () => {
  assert.doesNotMatch(monthSection({ ...month, computerSeconds: 7 * 3600 }), /used up/);
  assert.match(monthSection({ ...month, computerSeconds: 6 * 3600 }), /Almost used up\./);
  assert.match(monthSection({ ...month, computerSeconds: 0 }), /All used up\./);
});
