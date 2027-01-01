import test from 'node:test';
import assert from 'node:assert/strict';
import { assistantOf, createWorkspace, setConsent } from '@maxelle/core';
import {
  finishOnboardingState,
  onboardingAction,
  onboardingDraft,
  onboardingSubmit,
  startOnboarding,
  type OnboardingContext,
} from './onboarding.js';
import { deferredSetup, onboardingView, type OnboardingDraft } from './views/onboarding.js';
import type { ChooserState } from './views/models.js';

const chooser: ChooserState = {
  native: false,
  statuses: undefined,
  models: new Map(),
  hasKey: false,
};
const system = { platform: 'linux', permissions: [] };
const summary = (draft: OnboardingDraft) => onboardingView(draft, chooser, system);

function context(overrides: Partial<OnboardingContext> = {}): OnboardingContext {
  return {
    getState: () => createWorkspace(),
    commit: async (change) => {
      change(createWorkspace());
    },
    render() {},
    go() {},
    saveKey: async () => {},
    startRoom: async () => {},
    ...overrides,
  } as OnboardingContext;
}

function withFormData<T>(run: () => Promise<T> | T): Promise<T> {
  const previous = globalThis.FormData;
  class EmptyForm {
    has() {
      return false;
    }
    get() {
      return null;
    }
  }
  globalThis.FormData = EmptyForm as unknown as typeof FormData;
  return Promise.resolve()
    .then(run)
    .finally(() => {
      globalThis.FormData = previous;
    });
}

test('the summary treats skipped first-run steps as not set up', () => {
  const draft = startOnboarding(createWorkspace(), false);
  Object.assign(draft, { name: 'Sam', step: 5 });
  const html = summary(draft);
  assert.match(html, /<dt>Model<\/dt><dd>Not set — to do later<\/dd>/);
  assert.match(html, /<dt>May use<\/dt><dd>Not set — to do later<\/dd>/);
  assert.match(html, /<dt>Learns from<\/dt><dd>Not set — to do later<\/dd>/);
  assert.match(html, /<dt>On this computer<\/dt><dd>Not set — to do later<\/dd>/);
  assert.doesNotMatch(html, /llama3\.2/);
  assert.doesNotMatch(html, /A browser/);
  assert.equal(deferredSetup, 'Not set — to do later');
});

test('the summary shows choices the person actually continued with', () => {
  const draft = startOnboarding(createWorkspace(), false);
  Object.assign(draft, {
    name: 'Sam',
    step: 5,
    modelAnswered: true,
    accessAnswered: true,
    sourcesAnswered: true,
    localAnswered: true,
    browser: true,
    computer: false,
    sources: ['tasks'],
  });
  const html = summary(draft);
  assert.match(html, /<dt>Model<\/dt><dd>On this computer · llama3\.2<\/dd>/);
  assert.match(html, /<dt>May use<\/dt><dd>A browser<\/dd>/);
  assert.match(html, /<dt>Learns from<\/dt><dd>/);
  assert.match(html, /<dt>On this computer<\/dt><dd>You can change this later in Settings<\/dd>/);
});

test('a replay summary keeps the saved model and permissions after Skip', () => {
  let state = createWorkspace();
  state = setConsent(state, { browserControl: true, computerControl: false });
  state = { ...state, profile: { ...state.profile, name: 'Sam' } };
  const draft = startOnboarding(state, true);
  Object.assign(draft, { step: 5 });
  const html = summary(draft);
  assert.match(html, /<dt>Model<\/dt><dd>On this computer · llama3\.2<\/dd>/);
  assert.match(html, /<dt>May use<\/dt><dd>A browser<\/dd>/);
});

test('skipping first-run permissions leaves optional access off', () => {
  const draft = startOnboarding(createWorkspace(), false);
  Object.assign(draft, { name: 'Sam' });
  const done = finishOnboardingState(createWorkspace(), draft);
  assert.equal(assistantOf(done).consents.browserControl, false);
  assert.equal(assistantOf(done).consents.computerControl, false);
});

test('continuing permissions saves the switches that were shown', () => {
  const draft = startOnboarding(createWorkspace(), false);
  Object.assign(draft, { name: 'Sam', accessAnswered: true, browser: true, computer: false });
  const done = finishOnboardingState(createWorkspace(), draft);
  assert.equal(assistantOf(done).consents.browserControl, true);
  assert.equal(assistantOf(done).consents.computerControl, false);
});

test('Skip on the model step marks the model as unanswered', async () => {
  const draft = startOnboarding(createWorkspace(), false);
  draft.step = 1;
  await withFormData(() => onboardingAction('onboard-skip', context()));
  assert.equal(onboardingDraft()?.step, 2);
  assert.equal(onboardingDraft()?.modelAnswered, false);
  assert.equal(draft.provider, 'ollama');
});

test('Finish shows a saving state and ignores a second submit', async () => {
  const draft = startOnboarding(createWorkspace(), false);
  Object.assign(draft, { name: 'Sam', step: 5 });
  let release: (() => void) | undefined;
  let commits = 0;
  const renders: boolean[] = [];
  const ctx = context({
    render() {
      renders.push(onboardingDraft()?.finishing === true);
    },
    commit: () =>
      new Promise((resolve) => {
        commits++;
        release = () => resolve();
      }),
  });
  await withFormData(async () => {
    const first = onboardingSubmit({} as HTMLFormElement, ctx);
    await Promise.resolve();
    assert.equal(onboardingDraft()?.finishing, true);
    assert.ok(renders.includes(true));
    const busy = summary(onboardingDraft()!);
    assert.match(busy, /aria-busy="true"/);
    assert.match(busy, /Saving your setup…/);
    assert.match(busy, /<button type="submit"[^>]*disabled[^>]*>Saving…<\/button>/);
    await onboardingSubmit({} as HTMLFormElement, ctx);
    assert.equal(commits, 1);
    release?.();
    await first;
  });
  assert.equal(onboardingDraft(), undefined);
});

test('a failed Finish restores the summary so it can be tried again', async () => {
  const draft = startOnboarding(createWorkspace(), false);
  Object.assign(draft, { name: 'Sam', step: 5 });
  const ctx = context({
    commit: async () => {
      throw new Error('disk full');
    },
  });
  await withFormData(async () => {
    await assert.rejects(() => onboardingSubmit({} as HTMLFormElement, ctx), /disk full/);
  });
  assert.equal(onboardingDraft()?.finishing, false);
  assert.equal(onboardingDraft()?.step, 5);
});
