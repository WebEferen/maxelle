import * as core from '@maxelle/core';
import { setApiKey } from '@maxelle/desktop-platform';
import { providerDescriptors } from '@maxelle/providers/catalog';
import type { RoutineSource } from '@maxelle/emotion';
import type { ActivityContext } from './activity.js';
import { onboardingView, type OnboardingDraft } from './views/onboarding.js';
import { learnableSources, usesKey } from './views/settings.js';

export interface OnboardingContext extends ActivityContext {
  hasKey: boolean;
  keySaved(): void;
  saveKey?: typeof setApiKey;
  startRoom(text: string): Promise<void>;
}

const noteIds = { working: 'onboarding-working', help: 'onboarding-help' } as const;
const prefixes = { working: 'Working on: ', help: 'Wants help with: ' } as const;

let draft: OnboardingDraft | undefined;

export function startOnboarding(state: core.Workspace, replay: boolean): OnboardingDraft {
  const assistant = core.assistantOf(state);
  const answer = (key: keyof typeof noteIds) => {
    const text = assistant.memory.find((note) => note.id === noteIds[key])?.text ?? '';
    return text.startsWith(prefixes[key]) ? text.slice(prefixes[key].length) : text;
  };
  draft = {
    step: 0,
    question: 0,
    replay,
    name: state.profile.name,
    provider: state.settings.provider,
    model: state.settings.model,
    working: answer('working'),
    help: answer('help'),
    sources: assistant.routines.enabled ? [...assistant.routines.sources] : [],
    sourcesAnswered: false,
    keySaved: false,
  };
  return draft;
}

/** Setup shows on first run and on replay. A named workspace is never forced into it. */
export function onboardingScreen(state: core.Workspace, native: boolean): string | undefined {
  if (!draft && !state.profile.name) startOnboarding(state, false);
  return draft && onboardingView(draft, native);
}
export const onboardingActive = () => draft !== undefined;

export function finishOnboardingState(
  state: core.Workspace,
  answers: OnboardingDraft,
  now = new Date(),
): core.Workspace {
  let next = core.setProfile(state, { name: answers.name });
  next = core.setSettings(next, { provider: answers.provider, model: answers.model });
  if (answers.sourcesAnswered)
    next = core.setRoutineSources(next, answers.sources.length > 0, answers.sources);
  for (const key of ['working', 'help'] as const) {
    const text = answers[key].trim();
    if (!text) continue;
    next = core.saveMemory(
      next,
      {
        id: noteIds[key],
        scope: core.assistantOf(next).memory.find((note) => note.id === noteIds[key])?.scope ?? {
          kind: 'user',
        },
        text: (prefixes[key] + text).slice(0, 600),
        origin: { kind: 'onboarding', label: 'Your answer during setup', ref: '' },
      },
      now,
    );
  }
  return core.patchAssistant(next, { onboardedAt: now.toISOString() });
}

/** Copies what is typed into the draft so Back and re-renders keep it. */
function capture(form: HTMLFormElement, current: OnboardingDraft) {
  const data = new FormData(form);
  const get = (key: string) => String(data.get(key) ?? '').trim();
  if (current.step === 0 && data.has('name')) current.name = get('name');
  if (current.step === 1) {
    if (data.has('provider')) current.provider = get('provider');
    if (data.has('model')) current.model = get('model');
  }
  if (current.step === 2 && data.has('text')) {
    if (current.question === 0) current.working = get('text');
    else current.help = get('text');
  }
}

function forward(current: OnboardingDraft) {
  if (current.step === 2 && current.question < 2) current.question++;
  else if (current.step < 3) current.step++;
}

function show(ctx: OnboardingContext) {
  ctx.render();
  const root = globalThis.document;
  const target =
    root?.querySelector<HTMLElement>(
      '#onboard-form :is(input[type=text],textarea,input:not([type]))',
    ) ?? root?.querySelector<HTMLElement>('#onboard-form h1');
  target?.focus({ preventScroll: true });
  globalThis.window?.scrollTo(0, 0);
}

export async function onboardingSubmit(form: HTMLFormElement, ctx: OnboardingContext) {
  const current = draft;
  if (!current) return;
  capture(form, current);
  if (current.step === 0 && !current.name) throw new Error('Enter your name.');
  if (current.step === 1) {
    const key = String(new FormData(form).get('key') ?? '').trim();
    if (key && ctx.native && usesKey(current.provider)) {
      await (ctx.saveKey ?? setApiKey)(key);
      current.keySaved = true;
      ctx.keySaved();
    }
  }
  if (current.step === 2 && current.question === 2) current.sourcesAnswered = true;
  if (current.step < 3) {
    forward(current);
    show(ctx);
    return;
  }
  const seed = current.replay ? '' : [current.working, current.help].filter(Boolean).join('\n\n');
  await ctx.commit((state) => finishOnboardingState(state, current));
  draft = undefined;
  if (seed) await ctx.startRoom(seed);
  else ctx.go(current.replay ? 'settings' : 'team');
}

export async function onboardingAction(action: string, ctx: OnboardingContext) {
  const current = draft;
  if (!current) return;
  const form = globalThis.document?.querySelector<HTMLFormElement>('#onboard-form');
  if (action === 'onboard-close') {
    draft = undefined;
    ctx.go('settings');
    return;
  }
  if (action === 'onboard-back') {
    if (form) capture(form, current);
    if (current.step === 2 && current.question > 0) current.question--;
    else if (current.step > 0) current.step--;
  }
  if (action === 'onboard-skip') {
    // Skipping keeps whatever was there before.
    if (current.step === 1) {
      const saved = ctx.getState().settings;
      current.provider = saved.provider;
      current.model = saved.model;
    }
    forward(current);
  }
  show(ctx);
}

/** Returns false for controls that are not part of setup. */
export function onboardingChange(target: Element, ctx: OnboardingContext): boolean {
  const current = draft;
  if (!current) return false;
  if (target instanceof HTMLInputElement && target.dataset.assist?.startsWith('onboard:')) {
    const source = learnableSources.find(([id]) => 'onboard:' + id === target.dataset.assist)?.[0];
    if (source) toggleSource(current, source, target.checked);
    ctx.render();
    return true;
  }
  const form = target.closest<HTMLFormElement>('#onboard-form');
  if (!form || current.step !== 1) return Boolean(form);
  const name = target.getAttribute('name');
  if (name !== 'kind' && name !== 'provider') return true;
  capture(form, current);
  if (name === 'kind')
    current.provider = (target as HTMLInputElement).value === 'local' ? 'ollama' : 'openai';
  const saved = ctx.getState().settings;
  current.model =
    current.provider === saved.provider
      ? saved.model
      : (providerDescriptors.find((p) => p.id === current.provider)?.defaultModel ?? current.model);
  ctx.render();
  return true;
}
function toggleSource(current: OnboardingDraft, source: RoutineSource, on: boolean) {
  current.sources = current.sources.filter((entry) => entry !== source);
  if (on) current.sources.push(source);
  current.sourcesAnswered = true;
}
