import type { Effort, Workspace } from '@maxelle/core';
import { providerNames } from './views/models.js';

export const effortNames: Record<Effort | '', string> = {
  '': 'Automatic',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};
const shortNames: Record<string, string> = { openai: 'OpenAI', ollama: 'Local' };
export const nameOf = (provider: string) =>
  shortNames[provider] ?? providerNames[provider] ?? provider;

/** One line under the menu entry, so the current choice is visible without opening the panel. */
export function modelLine({ settings }: Workspace): string {
  return [
    nameOf(settings.provider),
    settings.model,
    ...(settings.effort ? [effortNames[settings.effort] + ' effort'] : []),
  ].join(' · ');
}
