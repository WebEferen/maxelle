import type { RoutineSource } from '@maxelle/emotion';
import { escapeText as e, field, input } from '@maxelle/design-system';
import { act, sourceNames } from './activity.js';
import { learnableSources, switchRow } from './switches.js';
import { modelChooser, providerNames, savedKey, type ChooserState } from './models.js';
import { micButton } from './mic.js';
import { premiumRow } from './plan.js';
import type { ModelDraft } from '../accounts.js';
import type { SystemPermissions } from '@maxelle/desktop-platform';
import { controlSwitches, systemAccess } from './access.js';

export interface OnboardingDraft extends ModelDraft {
  step: 0 | 1 | 2 | 3 | 4 | 5;
  question: 0 | 1 | 2;
  replay: boolean;
  name: string;
  working: string;
  help: string;
  sources: RoutineSource[];
  /** Sources change only when the person actually went through that question. */
  sourcesAnswered: boolean;
  browser: boolean;
  computer: boolean;
  accessAnswered: boolean;
  /** True after submitting a model, choosing a local model, or on replay with a saved model. */
  modelAnswered: boolean;
  /** The downloaded model chosen on the "On this computer" step, while it is still selected. */
  localModelChosen?: string;
  /** True after Continue on the local-models step, or on replay. */
  localAnswered: boolean;
  /** True while Finish is saving, so the summary can show progress and ignore a second submit. */
  finishing: boolean;
}

/** Shown on the summary for a first-run step the person skipped. */
export const deferredSetup = 'Not set, to do later';

const stepNames = ['Your name', 'Model', 'About you', 'Permissions', 'On this computer', 'Summary'];
export const questions = [
  'Who are you and what are you working on?',
  'What should I help with?',
  'What may I learn from?',
] as const;

const next = (label = 'Continue', disabled = false) =>
  `<button type="submit" class="jx-button jx-button--primary act"${disabled ? ' disabled' : ''}>${label}</button>`;
const footer = (draft: OnboardingDraft, primary: string, skippable: boolean, skip = 'Skip') =>
  '<div class="ob-footer">' +
  (draft.step
    ? act('onboard-back', 'Back', {
        variant: 'ghost',
        pictogram: 'left',
        attrs: draft.finishing ? { disabled: true } : {},
      })
    : '') +
  '<span></span>' +
  (skippable ? act('onboard-skip', skip, { variant: 'ghost' }) : '') +
  primary +
  '</div>';

/** First-run skips stay unanswered; a replay skip keeps what was already saved. */
const skippedOnFirstRun = (draft: OnboardingDraft, answered: boolean) => !answered && !draft.replay;

function nameStep(draft: OnboardingDraft): string {
  return (
    '<h1 tabindex="-1">What’s your name?</h1><p class="ob-lead">This is how your team will address you.</p>' +
    field(
      'Name',
      input({
        name: 'name',
        value: draft.name,
        attrs: { maxlength: 80, autocomplete: 'given-name', required: true },
      }),
    ) +
    footer(draft, next(), false)
  );
}

function modelStep(draft: OnboardingDraft, chooser: ChooserState): string {
  // A field of its own for each provider, so what was typed for one is never saved for another.
  const paid = draft.provider === 'gemini' ? 'gemini' : 'openai';
  const keyField = chooser.native
    ? '<div class="ob-key">' +
      field(
        savedKey(paid, chooser) ? 'API key (saved, leave empty to keep it)' : 'API key',
        input({
          type: 'password',
          name: paid === 'gemini' ? 'geminiKey' : 'key',
          attrs: { maxlength: 512, autocomplete: 'off' },
        }),
      ) +
      act('model-save-key', 'Save key') +
      '</div><p class="ob-hint">Kept in your system credential store, never in the workspace.</p>'
    : '<p class="ob-hint">API keys can be saved in the desktop app.</p>';
  return (
    '<h1 tabindex="-1">Where should replies come from?</h1><p class="ob-lead">You can change this later in Settings.</p>' +
    modelChooser(draft, chooser, { keyField }) +
    footer(draft, next(), true)
  );
}

const bubble = (question: string, answer: string) =>
  `<div class="ob-turn"><p class="ob-asked">${e(question)}</p>${answer ? `<p class="ob-answer">${e(answer)}</p>` : '<p class="ob-answer ob-skipped">Skipped</p>'}</div>`;

function talkStep(draft: OnboardingDraft, dictation: boolean): string {
  const answers = [draft.working, draft.help];
  const past = questions
    .slice(0, draft.question)
    .map((question, index) => bubble(question, answers[index] ?? ''))
    .join('');
  const question = questions[draft.question];
  const answer =
    draft.question === 2
      ? '<p class="ob-hint">Everything starts off. Turning one on lets me notice routines in it, on this computer.</p><div class="set-panel">' +
        learnableSources
          .map(([source, consequence]) =>
            switchRow(
              'onboard:' + source,
              sourceNames[source],
              consequence,
              draft.sources.includes(source),
            ),
          )
          .join('') +
        '</div>' +
        (draft.replay
          ? '<p class="ob-hint">Turning a source off deletes the activity learned from it.</p>'
          : '')
      : `<div class="ob-answer-field"><textarea name="text" rows="3" maxlength="560" aria-labelledby="ob-question" placeholder="${draft.question ? 'For example, keeping track of follow-ups' : 'For example, I design apps and I am launching a beta'}">${e(draft.question ? draft.help : draft.working)}</textarea>${dictation ? micButton('setup:' + draft.question) : ''}</div>`;
  return (
    (past ? `<div class="ob-thread">${past}</div>` : '') +
    `<div class="ob-current"><img src="./assets/maxelle.svg" alt=""><h1 id="ob-question" tabindex="-1">${question}</h1></div>` +
    answer +
    footer(draft, next(), true)
  );
}

function accessStep(
  draft: OnboardingDraft,
  system: SystemPermissions,
  places: number,
  syncing: boolean,
  native: boolean,
): string {
  return (
    '<h1 tabindex="-1">What may I do on this computer?</h1><p class="ob-lead">Nothing here is required. You can change it any time in Settings, Permissions.</p>' +
    controlSwitches('onboard:', draft, system) +
    systemAccess(system, places, syncing, native) +
    footer(draft, next(), true)
  );
}

function localStep(draft: OnboardingDraft, local: string): string {
  return (
    '<h1 tabindex="-1">Models on this computer</h1><p class="ob-lead">Both are optional. What they read stays here, and a download goes on while you finish. You can do this later in Settings.</p>' +
    (local || '<p class="ob-hint">You can download them in the desktop app.</p>') +
    footer(draft, next(), true, 'Later')
  );
}

function summaryStep(draft: OnboardingDraft): string {
  const provider = providerNames[draft.provider] ?? draft.provider;
  const item = (label: string, value: string) =>
    `<div><dt>${label}</dt><dd>${e(value || 'Not set')}</dd></div>`;
  const first = !draft.replay && (draft.working || draft.help);
  const finishLabel = first ? 'Start the conversation' : 'Finish';
  const model = skippedOnFirstRun(draft, draft.modelAnswered)
    ? deferredSetup
    : draft.model
      ? `${provider} · ${draft.model}`
      : provider;
  const mayUse = skippedOnFirstRun(draft, draft.accessAnswered)
    ? deferredSetup
    : [draft.browser ? 'A browser' : '', draft.computer ? 'Apps on this computer' : '']
        .filter(Boolean)
        .join(', ') || 'Nothing';
  const learns = skippedOnFirstRun(draft, draft.sourcesAnswered)
    ? deferredSetup
    : draft.sources.map((source) => sourceNames[source]).join(', ') || 'Nothing';
  const local = draft.localModelChosen
    ? draft.localModelChosen
    : skippedOnFirstRun(draft, draft.localAnswered)
      ? deferredSetup
      : 'You can change this later in Settings';
  return (
    `<h1 tabindex="-1">Ready, ${e(draft.name)}.</h1><p class="ob-lead">${first ? 'Your answer becomes the first message to Maxelle.' : 'Check your answers.'}</p>` +
    '<dl class="ob-summary">' +
    item('Model', model) +
    item('About you', draft.working) +
    item('Help with', draft.help) +
    item('May use', mayUse) +
    item('Learns from', learns) +
    item('On this computer', local) +
    '</dl>' +
    premiumRow(
      'basic',
      'Want them to work while this computer is off?',
      'You start on Basic, which is free. Premium adds a computer in the cloud.',
    ) +
    (draft.finishing
      ? '<p class="ob-saving" role="status"><i aria-hidden="true"></i>Saving your setup…</p>'
      : '') +
    footer(draft, next(draft.finishing ? 'Saving…' : finishLabel, draft.finishing), false)
  );
}

export function onboardingView(
  draft: OnboardingDraft,
  chooser: ChooserState,
  system: SystemPermissions,
  local = '',
  places = 0,
  syncing = false,
): string {
  const body =
    draft.step === 0
      ? nameStep(draft)
      : draft.step === 1
        ? modelStep(draft, chooser)
        : draft.step === 2
          ? talkStep(draft, chooser.native)
          : draft.step === 3
            ? accessStep(draft, system, places, syncing, chooser.native)
            : draft.step === 4
              ? localStep(draft, local)
              : summaryStep(draft);
  return (
    '<main class="onboarding" data-drafts><div class="ob-top">' +
    `<span class="ob-brand"><img src="./assets/maxelle-avatar.png" alt="" width="28" height="28">Maxelle</span>` +
    (draft.replay
      ? act('onboard-close', 'Close setup', { variant: 'icon', pictogram: 'close' })
      : '') +
    '</div><div class="ob-body">' +
    `<div class="ob-progress" role="progressbar" aria-valuemin="1" aria-valuemax="${stepNames.length}" aria-valuenow="${draft.step + 1}" aria-label="Setup progress">` +
    stepNames.map((_, index) => `<i${index <= draft.step ? ' data-done' : ''}></i>`).join('') +
    `</div><p class="ob-step">Step ${draft.step + 1} of ${stepNames.length} · ${stepNames[draft.step]}</p>` +
    `<form id="onboard-form" class="ob-form" data-key="step:${draft.step}:${draft.step === 2 ? draft.question : 0}"${draft.finishing ? ' aria-busy="true"' : ''}>${body}</form></div></main>`
  );
}
