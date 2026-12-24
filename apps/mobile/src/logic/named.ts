import { chatChoices, matchingChats, mentionSpans, type ChatChoice } from '@maxelle/core';
import type { Workspace } from '@maxelle/core';

/** What "#" offers on a phone: chats and groups. */
export const nameable = (workspace: Workspace): ChatChoice[] =>
  chatChoices(workspace).filter(({ kind }) => kind === 'chat' || kind === 'group');

/** The list for a "#" being typed at the end of the message, newest first. */
export function suggestions(text: string, choices: readonly ChatChoice[]): ChatChoice[] {
  const typed = /(?:^|\s)#([^#\n]{0,40})$/.exec(text)?.[1];
  if (typed === undefined) return [];
  return matchingChats(choices, typed)
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 5);
}

export const pick = (text: string, title: string): string =>
  text.slice(0, text.lastIndexOf('#')) + `#${title} `;

/** One Backspace that reaches a name takes the whole of it. */
export function erased(before: string, after: string, titles: readonly string[]): string {
  if (after.length !== before.length - 1) return after;
  let at = 0;
  while (at < after.length && before[at] === after[at]) at++;
  if (before.slice(at + 1) !== after.slice(at)) return after;
  const span = mentionSpans(before, titles, '#').find(({ start, end }) => at >= start && at < end);
  return span ? before.slice(0, span.start) + before.slice(span.end) : after;
}
