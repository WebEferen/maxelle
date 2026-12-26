import type { Message } from '@maxelle/core';
import type { Nearby, PlacesPlatform } from './places.js';

export interface NearbyPlace extends Nearby {
  meters: number;
}
export type NearbyState =
  | { step: 'idle' | 'ask' | 'denied' | 'looking' | 'nothing' | 'failed' }
  | { step: 'found'; places: NearbyPlace[] };

const idle: NearbyState = { step: 'idle' };
const freshFor = 10 * 60_000;

/** Whether the card may look without a tap. */
export const searchesByItself = (
  message: Pick<Message, 'createdAt'>,
  arrivedWhileOpen: boolean,
  now = Date.now(),
): boolean => arrivedWhileOpen || now - Date.parse(message.createdAt) < freshFor;

type At = Pick<Nearby, 'latitude' | 'longitude'>;
export function metersBetween(from: At, to: At): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const a =
    Math.sin(radians(to.latitude - from.latitude) / 2) ** 2 +
    Math.cos(radians(from.latitude)) *
      Math.cos(radians(to.latitude)) *
      Math.sin(radians(to.longitude - from.longitude) / 2) ** 2;
  return 12_742_000 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function distanceLabel(meters: number): string {
  const rounded = Math.max(10, Math.round(meters / 10) * 10);
  return rounded < 1000 ? `${rounded} m` : `${(meters / 1000).toFixed(1)} km`;
}

export function mapsSearch(system: PlacesPlatform['system'], query: string): string {
  const q = encodeURIComponent(query);
  if (system === 'android') return `geo:0,0?q=${q}`;
  if (system === 'ios') return `https://maps.apple.com/?q=${q}`;
  return `https://www.google.com/maps/search/?api=1&query=${q}`;
}

/** Goes to a model, so it names the places and nothing about where the person is. */
export const aboutThese = (places: readonly Nearby[]): string =>
  [
    'What do you know about these places?',
    ...places.map(({ name, address }) => '- ' + [name, address].filter(Boolean).join(', ')),
  ].join('\n');

/** Results by message, in memory only. */
export function createNearby(platform: PlacesPlatform) {
  const states = new Map<string, NearbyState>();
  const listeners = new Set<() => void>();
  const set = (id: string, state: NearbyState) => {
    states.set(id, state);
    for (const listener of listeners) listener();
  };

  /** `tapped` is a press of the person, the only time the system may ask them. */
  async function look(id: string, query: string, tapped: boolean): Promise<void> {
    const before = states.get(id) ?? idle;
    if (!platform.nearby || before.step === 'looking') return;
    if (!tapped && before !== idle) return;
    try {
      let access = await platform.permission();
      if (access === 'ask' && tapped) {
        await platform.ask();
        access = await platform.permission();
      }
      if (access !== 'on') {
        if (access === 'off') set(id, { step: 'denied' });
        else if (tapped) set(id, { step: 'ask' });
        return;
      }
      // Another call may have started while this one waited.
      if (states.get(id)?.step === 'looking') return;
      set(id, { step: 'looking' });
      const here = await platform.here();
      const places = (await platform.nearby(query, here.latitude, here.longitude))
        .map((place) => ({ ...place, meters: metersBetween(here, place) }))
        .sort((a, b) => a.meters - b.meters);
      set(id, places.length ? { step: 'found', places } : { step: 'nothing' });
    } catch {
      set(id, { step: 'failed' });
    }
  }

  return {
    platform,
    state: (id: string): NearbyState => states.get(id) ?? idle,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    look,
  };
}
export type NearbySearch = ReturnType<typeof createNearby>;
