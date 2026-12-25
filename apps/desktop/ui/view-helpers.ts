import { escapeText } from '@maxelle/design-system';
import type { Agent } from '@maxelle/core';

export {
  action,
  button,
  escapeText,
  field,
  icon,
  input,
  installControls,
  menu,
  options,
  select,
  selectField,
  titleBlock,
  toggle,
} from '@maxelle/design-system';
export type { IconName } from '@maxelle/design-system';

export function dateKey(date: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function localDate(key: string): Date {
  const [year = 0, month = 1, day = 1] = key.split('-').map(Number);
  return new Date(year, month - 1, day, 12);
}

export function shiftDay(key: string, delta: number): string {
  const date = localDate(key);
  date.setDate(date.getDate() + delta);
  return dateKey(date);
}

export function prettyDate(
  key: string,
  options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' },
): string {
  return key ? localDate(key).toLocaleDateString('en-US', options) : 'Unscheduled';
}

export function instantInput(iso: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  const time = [date.getHours(), date.getMinutes()]
    .map((value) => String(value).padStart(2, '0'))
    .join(':');
  return `${dateKey(date)}T${time}`;
}

export function agentArt(id?: string): string {
  return './assets/' + (id === 'mira' || id === 'niko' ? id : 'maxelle') + '.svg';
}

/** The same for a small place, where the dots of the logo would run together. */
export function agentFace(id?: string): string {
  const art = agentArt(id);
  return art.endsWith('maxelle.svg') ? './assets/maxelle-avatar.png' : art;
}

export function avatar(agent?: Pick<Agent, 'id'>): string {
  return (
    '<img class="avatar" alt="" width="42" height="42" src="' +
    escapeText(agentFace(agent?.id)) +
    '">'
  );
}
