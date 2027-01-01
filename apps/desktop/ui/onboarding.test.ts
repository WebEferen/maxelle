import test from 'node:test';
import assert from 'node:assert/strict';
import { assistantOf, createWorkspace, setConsent, type Workspace } from '@maxelle/core';
import { chooseProvider } from './accounts.js';
import { LocalModelsControl } from './local-models.js';
import {
  chooseOnboardingLocalModel,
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

async function submitFields(ctx: OnboardingContext, fields: Record<string, string> = {}) {
  const previous = globalThis.FormData;
  class FieldsForm {
    has(key: string) {
      return Object.hasOwn(fields, key);
    }
    get(key: string) {
      return Object.hasOwn(fields, key) ? fields[key] : null;
    }
  }
  globalThis.FormData = FieldsForm as unknown as typeof FormData;
  try {
    await onboardingSubmit({} as HTMLFormElement, ctx);
  } finally {
    globalThis.FormData = previous;
  }
}

/** The model field the Model step actually submits, if it shows one. */
function modelFields(draft: OnboardingDraft): Record<string, string> {
  const match = /<input[^>]*name="model"[^>]*>/.exec(summary(draft));
  if (!match) return {};
  return { model: /\bvalue="([^"]*)"/.exec(match[0])?.[1] ?? '' };
}

async function finishDraft(state: Workspace): Promise<Workspace> {
  let saved = state;
  onboardingDraft()!.step = 5;
  const ctx = context({
    getState: () => saved,
    commit: async (change) => {
      saved = change(saved);
    },
  });
  await submitFields(ctx);
  return saved;
}

test('continuing the model step without selecting a model leaves it not set', async () => {
  const state = createWorkspace();
  const draft = startOnboarding(state, false);
  Object.assign(draft, { name: 'Sam', step: 1 });
  const ctx = context({ getState: () => state });
  const fields = modelFields(draft);
  assert.deepEqual(fields, {});
  await submitFields(ctx, fields);
  assert.equal(draft.step, 2);
  assert.equal(draft.modelAnswered, false);
  draft.step = 5;
  assert.match(summary(draft), /<dt>Model<\/dt><dd>Not set — to do later<\/dd>/);
  assert.doesNotMatch(summary(draft), /llama3\.2/);
  const done = await finishDraft(state);
  assert.equal(done.settings.model, state.settings.model);
});

test('the last model step answer counts after choosing a model and returning to accounts', async () => {
  const state = createWorkspace();
  const draft = startOnboarding(state, false);
  Object.assign(draft, { name: 'Sam', step: 1 });
  const ctx = context({ getState: () => state });
  chooseProvider(draft, 'ollama', state.settings);
  assert.deepEqual(modelFields(draft), { model: 'llama3.2' });
  await submitFields(ctx, { model: 'qwen3.5:2b' });
  assert.equal(draft.modelAnswered, true);
  draft.step = 5;
  assert.match(summary(draft), /<dt>Model<\/dt><dd>On this computer · qwen3\.5:2b<\/dd>/);

  draft.step = 2;
  await withFormData(() => onboardingAction('onboard-back', ctx));
  assert.equal(draft.step, 1);
  chooseProvider(draft, '', state.settings);
  await submitFields(ctx, modelFields(draft));
  assert.equal(draft.modelAnswered, false);
  draft.step = 5;
  assert.match(summary(draft), /<dt>Model<\/dt><dd>Not set — to do later<\/dd>/);
  const done = await finishDraft(state);
  assert.equal(done.settings.provider, state.settings.provider);
  assert.equal(done.settings.model, state.settings.model);
});

test('continuing a replay model step without a new selection keeps the saved model', async () => {
  const state = createWorkspace();
  const draft = startOnboarding(state, true);
  Object.assign(draft, { name: 'Sam', step: 1, local: false });
  const ctx = context({ getState: () => state });
  await submitFields(ctx, modelFields(draft));
  assert.equal(draft.modelAnswered, true);
  draft.step = 5;
  assert.match(summary(draft), /<dt>Model<\/dt><dd>On this computer · llama3\.2<\/dd>/);
  const done = await finishDraft(state);
  assert.equal(done.settings.model, state.settings.model);
});

for (const leave of ['Continue', 'Later'] as const) {
  test('a local model chosen after skipping Model is shown and saved (' + leave + ')', async () => {
    const state = createWorkspace();
    const draft = startOnboarding(state, false);
    Object.assign(draft, { name: 'Sam', step: 1 });
    const ctx = context({ getState: () => state });
    await withFormData(() => onboardingAction('onboard-skip', ctx));
    assert.equal(draft.modelAnswered, false);
    draft.step = 4;
    const local = new LocalModelsControl({
      request: async () => ({ models: [], ollama: { running: true, models: [] } }),
      visible: () => false,
      changed() {},
      async use(model) {
        chooseOnboardingLocalModel(onboardingDraft()!, model);
      },
      modal() {},
      close() {},
      open: async () => {},
      confirmRemoval: () => '',
    });
    await local.action('local-use', 'qwen3.5:2b');
    if (leave === 'Continue') await submitFields(ctx);
    else await withFormData(() => onboardingAction('onboard-skip', ctx));
    assert.equal(draft.step, 5);
    assert.equal(draft.modelAnswered, true);
    const html = summary(draft);
    assert.match(html, /<dt>Model<\/dt><dd>On this computer · qwen3\.5:2b<\/dd>/);
    assert.match(html, /<dt>On this computer<\/dt><dd>qwen3\.5:2b<\/dd>/);
    const done = await finishDraft(state);
    assert.equal(done.settings.provider, 'ollama');
    assert.equal(done.settings.model, 'qwen3.5:2b');
  });
}

for (const action of ['onboard-skip', 'continue'] as const) {
  test(
    'returning to Model after choosing a local model keeps summary and saved state together (' +
      action +
      ')',
    async () => {
      const state = createWorkspace();
      const draft = startOnboarding(state, false);
      Object.assign(draft, { name: 'Sam', step: 4 });
      const ctx = context({ getState: () => state });
      chooseOnboardingLocalModel(draft, 'qwen3.5:2b');
      draft.step = 1;
      // The local model is still shown, so continuing keeps it.
      await submitFields(ctx, modelFields(draft));
      draft.step = 5;
      assert.match(summary(draft), /<dt>Model<\/dt><dd>On this computer · qwen3\.5:2b<\/dd>/);

      draft.step = 1;
      if (action === 'continue') {
        chooseProvider(draft, '', state.settings);
        await submitFields(ctx, modelFields(draft));
      } else await withFormData(() => onboardingAction(action, ctx));
      draft.step = 5;
      assert.match(summary(draft), /<dt>Model<\/dt><dd>Not set — to do later<\/dd>/);
      assert.match(summary(draft), /<dt>On this computer<\/dt><dd>Not set — to do later<\/dd>/);
      const done = await finishDraft(state);
      assert.equal(done.settings.provider, state.settings.provider);
      assert.equal(done.settings.model, state.settings.model);
    },
  );
}
