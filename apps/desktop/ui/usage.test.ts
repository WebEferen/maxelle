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
  assert.doesNotMatch(monthSection({ ...month, billing }), /Extra credits|billing-credits/);
  const closed = monthSection({ ...month, billing: { ...billing, credits: 2_500_000 } });
  assert.match(closed, /2,500 left\./);
  assert.doesNotMatch(closed, /billing-credits/);
  const open = monthSection({ ...month, plan: 'ultimate', billing: { ...billing, open: true } });
  assert.match(open, />0 left\. Used after your plan credits/);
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

test('plan credits show what is left, with a word at four fifths and at the end', () => {
  const show = (left: number, bought = 0) =>
    monthSection({
      ...month,
      plan: 'premium',
      billing: { ...billing, credits: left + bought, quota: { left, of: 2_000_000 } },
    });
  assert.match(show(1_500_000), /Plan credits[\s\S]*1,500 of 2,000 left for models\. New on /);
  assert.doesNotMatch(show(1_500_000), /used up|Extra credits/);
  assert.match(show(300_000), /300 of 2,000 left[\s\S]*Almost used up\./);
  assert.match(show(1), />1 of 2,000 left/);
  const over = show(0, 6_000_000);
  assert.match(over, />0 of 2,000 left[\s\S]*All used up\. Your extra credits are used now\./);
  assert.match(over, /6,000 left\./);
});

test('the computer warns at four fifths and at the end', () => {
  assert.doesNotMatch(monthSection({ ...month, computerSeconds: 7 * 3600 }), /used up/);
  assert.match(monthSection({ ...month, computerSeconds: 6 * 3600 }), /Almost used up\./);
  assert.match(monthSection({ ...month, computerSeconds: 0 }), /All used up\./);
});
