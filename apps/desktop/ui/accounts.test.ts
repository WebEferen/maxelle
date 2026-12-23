import test from 'node:test';
import assert from 'node:assert/strict';
import { assistantOf, createWorkspace } from '@maxelle/core';
import type { AccountStatuses, ModelOption } from '../bridge/platform.js';
import {
  accountPhase,
  Accounts,
  chooseProvider,
  customModel,
  pickModel,
  type AccountBridge,
  type ModelDraft,
} from './accounts.js';
import { finishOnboardingState, startOnboarding } from './onboarding.js';
import { limitsView } from './views/limits.js';
import { modelChooser, readyModel, type ChooserState } from './views/models.js';

const models: ModelOption[] = [
  { id: 'a', name: 'A', description: 'Small', isDefault: false, efforts: [] },
  { id: 'b', name: 'B <b>', description: '', isDefault: true, efforts: [] },
];
const out = { state: 'signed-out', label: '', error: '' } as const;
const tick = () => new Promise((resolve) => setTimeout(resolve, 15));
async function until(done: () => boolean) {
  while (!done()) await tick();
}

function fake(overrides: Partial<AccountBridge> = {}) {
  const calls: string[] = [];
  let statuses: AccountStatuses = { 'codex-sdk': out, 'claude-sdk': out };
  const bridge: AccountBridge = {
    statuses: async () => (calls.push('statuses'), statuses),
    limits: async () => undefined,
    login: async () => {
      statuses = { ...statuses, 'codex-sdk': { ...out, state: 'signing-in' } };
    },
    cancel: async () => {
      statuses = { ...statuses, 'codex-sdk': out };
    },
    logout: async () => {},
    models: async (provider) => (calls.push('models ' + provider), models),
    ...overrides,
  };
  return {
    bridge,
    calls,
    signIn() {
      statuses = { ...statuses, 'codex-sdk': { state: 'signed-in', label: 'Plus', error: '' } };
    },
  };
}

test('the default is preselected and an unlisted saved model stays as custom', () => {
  assert.deepEqual(pickModel(models, '', false), { selected: 'b', value: 'b' });
  assert.deepEqual(pickModel(models, 'a', false), { selected: 'a', value: 'a' });
  assert.deepEqual(pickModel(models, 'mine', false), { selected: customModel, value: 'mine' });
  assert.equal(pickModel(models, '', true).selected, customModel);
  const draft: ModelDraft = { provider: 'openai', model: 'x', local: false, custom: true };
  chooseProvider(draft, 'codex-sdk', { provider: 'openai', model: 'x' });
  assert.deepEqual(draft, { provider: 'codex-sdk', model: '', local: false, custom: false });
});

test('sign-in is polled only while it waits and the screen is visible', async (t) => {
  const { bridge, calls, signIn } = fake();
  const accounts = new Accounts(bridge, () => {}, 2);
  const screen = { chooser: true, provider: '', visible: true };
  t.after(() => accounts.show({ ...screen, chooser: false }));
  accounts.show(screen);
  await tick();
  assert.equal(calls.length, 1, 'nothing waits, so no polling');

  await accounts.login('codex-sdk');
  await until(() => calls.length > 2);
  accounts.show({ ...screen, visible: false });
  const hidden = calls.length;
  await tick();
  assert.equal(calls.length, hidden);

  accounts.show(screen);
  signIn();
  await until(() => accountPhase(accounts.statuses?.['codex-sdk']) === 'signed-in');
  const done = calls.length;
  await tick();
  assert.equal(calls.length, done);
});

test('leaving the screen stops polling and drops the fetched lists', async () => {
  const { bridge, calls } = fake();
  const accounts = new Accounts(bridge, () => {}, 2);
  accounts.show({ chooser: true, provider: 'openai', visible: true });
  await accounts.login('codex-sdk');
  await tick();
  assert.equal(accounts.models.get('openai')?.state, 'ready');
  accounts.show({ chooser: false, provider: '', visible: true });
  const left = calls.length;
  await tick();
  assert.equal(calls.length, left);
  assert.equal(accounts.models.size, 0);
  assert.equal(accounts.statuses, undefined);
});

test('a failed sign-in and a failed list say why', async () => {
  const { bridge } = fake({
    login: async () => {
      throw new Error('Browser would not open.');
    },
    models: async () => {
      throw new Error('No key saved.');
    },
  });
  const accounts = new Accounts(bridge, () => {});
  await accounts.login('claude-sdk');
  assert.equal(accountPhase(accounts.statuses?.['claude-sdk']), 'failed');
  await accounts.load('openai');
  const draft = { provider: 'openai', model: 'kept', local: false, custom: false };
  const state: ChooserState = {
    native: true,
    statuses: accounts.statuses,
    models: accounts.models,
    hasKey: false,
  };
  const html = modelChooser(draft, state);
  assert.match(html, /Could not load models: No key saved\./);
  assert.match(html, /value="kept"/);
  assert.match(html, /data-action="models-retry"/);
  assert.match(html, /Browser would not open\.[\s\S]*Try again/);
});

test('cards come first, the local model is a quiet step aside, previews say why', () => {
  const state: ChooserState = {
    native: false,
    statuses: undefined,
    models: new Map(),
    hasKey: false,
  };
  const draft = { provider: 'ollama', model: 'llama3.2', local: false, custom: false };
  const cards = modelChooser(draft, state);
  assert.match(
    cards,
    /ChatGPT[\s\S]*Claude[\s\S]*OpenAI API key[\s\S]*Use a model on this computer/,
  );
  assert.match(cards, /Claude Pro and Max plans cannot be used in other apps\./);
  assert.match(cards, /Signing in needs the desktop app\./);
  assert.doesNotMatch(cards, /aria-pressed="true"/);
  assert.match(modelChooser({ ...draft, local: true }, state), /Back to accounts/);

  const listed = modelChooser(
    { provider: 'codex-sdk', model: '', local: false, custom: false },
    {
      native: true,
      statuses: { 'codex-sdk': { ...out, state: 'signed-in' }, 'claude-sdk': out },
      models: new Map([['codex-sdk', { state: 'ready', models }]]),
      hasKey: false,
    },
  );
  assert.match(listed, /B &lt;b&gt;/);
  assert.match(listed, /value="b" selected/);
  assert.match(listed, /Enter another model\.\.\./);
});

test('setup offers a downloaded model in place of a missing default', () => {
  const state: ChooserState = {
    native: true,
    statuses: { 'codex-sdk': out, 'claude-sdk': out },
    models: new Map([['ollama', { state: 'ready', models }]]),
    hasKey: false,
  };
  const draft = { provider: 'ollama', model: 'llama3.2', local: true, custom: false };
  assert.match(modelChooser(draft, state), /name="model"[^>]*value="b"/);
  assert.match(modelChooser({ ...draft, model: 'mine' }, state), /name="model"[^>]*value="mine"/);
  assert.match(modelChooser({ ...draft, custom: true }, state), /value="llama3.2"/);
});

test('the first setup answer fills an empty profile and never overwrites one', () => {
  const draft = startOnboarding(createWorkspace(), false);
  Object.assign(draft, { name: 'Sam', working: 'I design apps', provider: 'codex-sdk', model: '' });
  const done = finishOnboardingState(createWorkspace(), draft);
  assert.equal(done.profile.about, 'I design apps');
  assert.equal(done.settings.model, 'gpt-5.2-codex');
  assert.equal(assistantOf(done).memory[0].text, 'About you: I design apps');

  draft.working = 'Something else';
  assert.equal(finishOnboardingState(done, draft).profile.about, 'I design apps');
});

test('a signed-in ChatGPT plan shows what is used and when it resets', async (t) => {
  const { bridge, signIn } = fake({
    limits: async () => ({
      reached: true,
      windows: [{ used: 100, minutes: 10080, resetsAt: '2026-12-26T22:33:00Z' }],
    }),
  });
  signIn();
  const accounts = new Accounts(bridge, () => {}, 2);
  const screen = { chooser: true, provider: '', visible: true };
  t.after(() => accounts.show({ ...screen, chooser: false }));
  accounts.show(screen);
  await until(() => accounts.limits !== undefined);
  const html = limitsView(accounts.limits, new Date('2026-12-22T12:00:00Z'));
  assert.match(html, /Weekly limit reached/);
  assert.match(html, /100% used/);
  assert.match(html, /Resets /);
  assert.equal(limitsView(undefined), '');
});

test('a default model is taken only once it can answer', () => {
  const state: ChooserState = {
    native: true,
    statuses: { 'codex-sdk': { ...out, state: 'signed-in' }, 'claude-sdk': out },
    models: new Map([['codex-sdk', { state: 'ready', models }]]),
    hasKey: false,
  };
  const draft = { provider: 'codex-sdk', model: '', local: false, custom: false };
  assert.equal(readyModel(draft, state), 'b');
  assert.equal(readyModel({ ...draft, model: 'mine', custom: true }, state), 'mine');
  assert.equal(readyModel({ ...draft, custom: true }, state), '');
  assert.equal(readyModel({ ...draft, provider: 'claude-sdk' }, state), '');
  assert.equal(readyModel({ ...draft, provider: 'openai' }, state), '');
  assert.equal(readyModel({ ...draft, provider: 'ollama', local: true }, state), '');
  assert.equal(readyModel(draft, { ...state, models: new Map() }), '');
});
