import type { Glance } from './services';

export const glance: Glance = {
  available: false,
  live: false,
  canTick: false,
  art: async () => '',
  ticked: async () => [],
  show: () => {},
  activities: {
    start: () => undefined,
    update: async () => false,
    end: async () => {},
    ids: () => [],
  },
};
