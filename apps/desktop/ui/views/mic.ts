import { escapeText as e, icon } from '@maxelle/design-system';

/** The key names one field, so leaving it can be noticed. */
export const micButton = (key: string) =>
  `<span class="mic"><span class="mic-status" aria-hidden="true"></span><button type="button" class="mic-button" data-action="voice-toggle" data-id="${e(key)}" aria-label="Dictate" title="Dictate" aria-pressed="false">${icon('mic')}</button></span>`;
