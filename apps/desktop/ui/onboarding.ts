import * as core from '@maxelle/core';
import type { RoutineSource } from '@maxelle/emotion';
import type { SystemPermissions } from '@maxelle/desktop-platform';
import type { ActivityContext } from './activity.js';
import { onboardingView, type OnboardingDraft } from './views/onboarding.js';
import { followSources } from './proactive.js';
import { learnableSources } from './views/switches.js';
import { fallbackModel, takesKey, type ChooserState } from './views/models.js';
import type { KeyProvider } from '../bridge/platform.js';

export interface OnboardingContext extends ActivityContext {
  /** Stores the key in the system credential store, never in the workspace. */
  saveKey(key: string, provider: KeyProvider): Promise<void>;
  startRoom(text: string): Promise<void>;
}

const noteIds = { working: 'onboarding-working', help: 'onboarding-help' } as const;
const prefixes = { working: 'About you: ', help: 'Wants help with: ' } as const;

let draft: OnboardingDraft | undefined;

export function startOnboarding(state: core.Workspace, replay: boolean): OnboardingDraft {
  const assistant = core.assistantOf(state);
  const answer = (key: keyof typeof noteIds) => {
    const text = assistant.memory.find((note) => note.id === noteIds[key])?.text ?? '';
    // Notes from the first version of setup started with "Working on: ".
    return text.replace(/^(?:About you|Working on|Wants help with): /, '');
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
    browser: assistant.consents.browserControl !== false,
    computer: assistant.consents.computerControl === true,
    sources: assistant.routines.enabled ? [...assistant.routines.sources] : [],
    sourcesAnswered: false,
    accessAnswered: false,
    modelAnswered: replay,
    localAnswered: replay,
    finishing: false,
    local: replay && state.settings.provider === 'ollama',
    custom: false,
  };
  return draft;
}

/** Setup shows on first run and on replay. A named workspace is never forced into it. */
export function onboardingScreen(
  state: core.Workspace,
  chooser: ChooserState,
  system: SystemPermissions,
  local = '',
  syncing = false,
): string | undefined {
  if (!draft && !state.profile.name) startOnboarding(state, false);
  return draft && onboardingView(draft, chooser, system, local, state.places?.length ?? 0, syncing);
}
export const onboardingActive = () => draft !== undefined;
export const onboardingDraft = () => draft;

export function finishOnboardingState(
  state: core.Workspace,
  answers: OnboardingDraft,
  now = new Date(),
): core.Workspace {
  let next = core.setProfile(state, { name: answers.name });
  next = core.setSettings(next, {
    provider: answers.provider,
    model: answers.model || fallbackModel(answers.provider),
  });
  if (answers.accessAnswered)
    next = core.setConsent(next, {
      browserControl: answers.browser,
      computerControl: answers.computer,
    });
  else if (!answers.replay)
    // Skipping permissions on first run leaves optional access off until Settings.
    next = core.setConsent(next, { browserControl: false, computerControl: false });
  const about = answers.working.trim();
  if (about && !next.profile.about) next = core.setProfile(next, { about });
  if (answers.sourcesAnswered)
    next = followSources(
      core.setRoutineSources(next, answers.sources.length > 0, answers.sources),
      now,
    );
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
  if (current.step === 2 && data.has('text')) {
    if (current.question === 0) current.working = get('text');
    else current.help = get('text');
  }
}

function forward(current: OnboardingDraft) {
  if (current.step === 2 && current.question < 2) current.question++;
  else if (current.step < 5) current.step++;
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

async function leaveModelStep(
  form: HTMLFormElement,
  current: OnboardingDraft,
  ctx: OnboardingContext,
): Promise<boolean> {
  const data = new FormData(form);
  const key = String(data.get(current.provider === 'gemini' ? 'geminiKey' : 'key') ?? '').trim();
  if (key && takesKey(current.provider)) await ctx.saveKey(key, current.provider);
  const model = data.get('model');
  // No account card was picked: the saved settings stay as they are.
  if (typeof model !== 'string') {
    Object.assign(current, ctx.getState().settings);
    delete current.localModelChosen;
    return false;
  }
  current.model = model.trim() || fallbackModel(current.provider);
  if (current.provider !== 'ollama' || current.model !== current.localModelChosen)
    delete current.localModelChosen;
  return true;
}

/** A downloaded model chosen on the "On this computer" step is the one Finish will save. */
export function chooseOnboardingLocalModel(current: OnboardingDraft, model: string) {
  Object.assign(current, {
    provider: 'ollama',
    model,
    local: true,
    custom: false,
    modelAnswered: true,
    localModelChosen: model,
  });
}

export async function onboardingSubmit(form: HTMLFormElement, ctx: OnboardingContext) {
  const current = draft;
  if (!current || current.finishing) return;
  capture(form, current);
  if (current.step === 0 && !current.name) throw new Error('Enter your name.');
  if (current.step === 1) {
    const submitted = await leaveModelStep(form, current, ctx);
    current.modelAnswered = submitted || current.replay;
  }
  if (current.step === 2 && current.question === 2) current.sourcesAnswered = true;
  if (current.step === 3) current.accessAnswered = true;
  if (current.step === 4) current.localAnswered = true;
  if (current.step < 5) {
    forward(current);
    show(ctx);
    return;
  }
  current.finishing = true;
  show(ctx);
  const seed = current.replay ? '' : [current.working, current.help].filter(Boolean).join('\n\n');
  try {
    await ctx.commit((state) => finishOnboardingState(state, current));
    draft = undefined;
    if (seed) await ctx.startRoom(seed);
    else ctx.go(current.replay ? 'settings' : 'home');
  } catch (error) {
    if (draft === current) {
      current.finishing = false;
      show(ctx);
    }
    throw error;
  }
}

export async function onboardingAction(action: string, ctx: OnboardingContext) {
  const current = draft;
  if (!current || current.finishing) return;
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
      Object.assign(current, ctx.getState().settings);
      current.modelAnswered = current.replay;
      delete current.localModelChosen;
    }
    if (current.step === 2 && current.question === 2)
      current.sourcesAnswered = current.replay && current.sourcesAnswered;
    if (current.step === 3) current.accessAnswered = current.replay && current.accessAnswered;
    if (current.step === 4) current.localAnswered = current.replay;
    forward(current);
  }
  show(ctx);
}

/** Returns false for controls that are not setup's source switches. */
export function onboardingChange(target: Element, allowControl: () => void): boolean {
  if (!draft || !(target instanceof HTMLInputElement)) return false;
  const key = target.dataset.assist;
  if (key === 'onboard:browser' || key === 'onboard:computer') {
    const { checked } = target;
    if (key === 'onboard:browser') draft.browser = checked;
    else {
      draft.computer = checked;
      if (checked) allowControl();
    }
    return true;
  }
  const source = learnableSources.find(([id]) => 'onboard:' + id === key)?.[0];
  if (!source) return false;
  // The switch already shows the answer, so nothing is redrawn and its motion completes.
  toggleSource(draft, source, target.checked);
  return true;
}
function toggleSource(current: OnboardingDraft, source: RoutineSource, on: boolean) {
  current.sources = current.sources.filter((entry) => entry !== source);
  if (on) current.sources.push(source);
  current.sourcesAnswered = true;
}
