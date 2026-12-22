import { providerDescriptors } from '@maxelle/providers/catalog';
import type { RoutineSource } from '@maxelle/emotion';
import { escapeText as e, field, input, selectField } from '@maxelle/design-system';
import { act, sourceNames } from './activity.js';
import { learnableSources, switchRow, usesKey } from './switches.js';

export interface OnboardingDraft {
  step: 0 | 1 | 2 | 3;
  question: 0 | 1 | 2;
  replay: boolean;
  name: string;
  provider: string;
  model: string;
  working: string;
  help: string;
  sources: RoutineSource[];
  /** Sources change only when the person actually went through that question. */
  sourcesAnswered: boolean;
  keySaved: boolean;
}

const stepNames = ['Your name', 'Model', 'About you', 'Summary'];
export const questions = [
  'What are you working on?',
  'What should I help with?',
  'What may I learn from?',
] as const;

const next = (label = 'Continue') =>
  `<button type="submit" class="jx-button jx-button--primary act">${label}</button>`;
const footer = (draft: OnboardingDraft, primary: string, skippable: boolean) =>
  '<div class="ob-footer">' +
  (draft.step ? act('onboard-back', 'Back', { variant: 'ghost', pictogram: 'left' }) : '') +
  '<span></span>' +
  (skippable ? act('onboard-skip', 'Skip', { variant: 'ghost' }) : '') +
  primary +
  '</div>';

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

function modelStep(draft: OnboardingDraft, native: boolean): string {
  const local = draft.provider === 'ollama';
  const choice = (value: string, title: string, hint: string, checked: boolean) =>
    `<label class="ob-choice"><input type="radio" name="kind" value="${value}"${checked ? ' checked' : ''}><span><strong>${title}</strong><small>${hint}</small></span></label>`;
  const providers = providerDescriptors.filter((p) => p.id !== 'ollama');
  return (
    '<h1 tabindex="-1">Where should replies come from?</h1><p class="ob-lead">You can change this later in Settings.</p>' +
    '<fieldset class="ob-choices"><legend class="sr-only">Model</legend>' +
    choice('local', 'On this computer', 'Ollama. Nothing leaves your machine.', local) +
    choice('cloud', 'A provider with your own key', 'Messages are sent to that provider.', !local) +
    '</fieldset>' +
    (local
      ? ''
      : selectField('Provider', {
          name: 'provider',
          options: providers.map((p) => ({ value: p.id, label: p.label })),
          value: draft.provider,
        })) +
    field(
      'Model name',
      input({ name: 'model', value: draft.model, attrs: { required: true, maxlength: 100 } }),
    ) +
    (local
      ? '<p class="ob-hint">Start Ollama and download this model first.</p>'
      : draft.provider === 'claude-sdk'
        ? '<p class="ob-hint">Start Maxelle with ANTHROPIC_API_KEY configured.</p>'
        : usesKey(draft.provider)
          ? native
            ? field(
                draft.keySaved
                  ? 'API key (saved, leave empty to keep it)'
                  : 'API key (optional now)',
                input({
                  type: 'password',
                  name: 'key',
                  attrs: { maxlength: 512, autocomplete: 'off' },
                }),
              ) +
              '<p class="ob-hint">Kept in your system credential store, never in the workspace.</p>'
            : '<p class="ob-hint">API keys can be saved in the desktop app.</p>'
          : '') +
    footer(draft, next(), true)
  );
}

const bubble = (question: string, answer: string) =>
  `<div class="ob-turn"><p class="ob-asked">${e(question)}</p>${answer ? `<p class="ob-answer">${e(answer)}</p>` : '<p class="ob-answer ob-skipped">Skipped</p>'}</div>`;

function talkStep(draft: OnboardingDraft): string {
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
      : `<textarea name="text" rows="3" maxlength="560" aria-labelledby="ob-question" placeholder="${draft.question ? 'For example, keeping track of follow-ups' : 'For example, launching a product beta'}">${e(draft.question ? draft.help : draft.working)}</textarea>`;
  return (
    (past ? `<div class="ob-thread">${past}</div>` : '') +
    `<div class="ob-current"><img src="./assets/maxelle.svg" alt=""><h1 id="ob-question" tabindex="-1">${question}</h1></div>` +
    answer +
    footer(draft, next(), true)
  );
}

function summaryStep(draft: OnboardingDraft): string {
  const provider =
    providerDescriptors.find((p) => p.id === draft.provider)?.label ?? draft.provider;
  const item = (label: string, value: string) =>
    `<div><dt>${label}</dt><dd>${e(value || 'Not set')}</dd></div>`;
  const first = !draft.replay && (draft.working || draft.help);
  return (
    `<h1 tabindex="-1">Ready, ${e(draft.name)}.</h1><p class="ob-lead">${first ? 'Your answer becomes the first message to Maxelle.' : 'Check your answers.'}</p>` +
    '<dl class="ob-summary">' +
    item('Model', `${provider} · ${draft.model}`) +
    item('Working on', draft.working) +
    item('Help with', draft.help) +
    item(
      'Learns from',
      draft.sources.map((source) => sourceNames[source]).join(', ') || 'Nothing',
    ) +
    '</dl>' +
    footer(draft, next(first ? 'Start the conversation' : 'Finish'), false)
  );
}

export function onboardingView(draft: OnboardingDraft, native: boolean): string {
  const body =
    draft.step === 0
      ? nameStep(draft)
      : draft.step === 1
        ? modelStep(draft, native)
        : draft.step === 2
          ? talkStep(draft)
          : summaryStep(draft);
  return (
    '<main class="onboarding" data-drafts><div class="ob-top">' +
    `<span class="ob-brand"><img src="./assets/maxelle-avatar.png" alt="" width="28" height="28">Maxelle</span>` +
    (draft.replay
      ? act('onboard-close', 'Close setup', { variant: 'icon', pictogram: 'close' })
      : '') +
    '</div><div class="ob-body">' +
    `<div class="ob-progress" role="progressbar" aria-valuemin="1" aria-valuemax="4" aria-valuenow="${draft.step + 1}" aria-label="Setup progress">` +
    stepNames.map((_, index) => `<i${index <= draft.step ? ' data-done' : ''}></i>`).join('') +
    `</div><p class="ob-step">Step ${draft.step + 1} of 4 · ${stepNames[draft.step]}</p>` +
    `<form id="onboard-form" class="ob-form" data-key="step:${draft.step}:${draft.step === 2 ? draft.question : 0}">${body}</form></div></main>`
  );
}
