import { dateKey, shiftDay } from './view-helpers.js';

export function clockTime(date: Date): string {
  return [date.getHours(), date.getMinutes()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

/** "in 40 min", "2 h ago", "tomorrow at 09:00". Never a raw timestamp. */
export function relativeTime(iso: string, now: Date): string {
  const at = new Date(iso);
  const minutes = Math.round((at.getTime() - now.getTime()) / 60_000);
  const size = Math.abs(minutes);
  const span = (text: string) => (minutes > 0 ? 'in ' + text : text + ' ago');
  if (!size) return 'now';
  if (size < 60) return span(size + ' min');
  const day = dateKey(at);
  const today = dateKey(now);
  if (size < 180 || (day === today && size < 720)) {
    const rest = size % 60;
    return span(Math.floor(size / 60) + ' h' + (rest && size < 180 ? ' ' + rest + ' min' : ''));
  }
  const clock = clockTime(at);
  if (day === today) return 'today at ' + clock;
  if (day === shiftDay(today, 1)) return 'tomorrow at ' + clock;
  if (day === shiftDay(today, -1)) return 'yesterday at ' + clock;
  const short: Intl.DateTimeFormatOptions =
    size < 6 * 1440 ? { weekday: 'long' } : { month: 'short', day: 'numeric' };
  const name = at.toLocaleDateString('en-US', short);
  return size < 6 * 1440 ? name + ' at ' + clock : name;
}
export const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
