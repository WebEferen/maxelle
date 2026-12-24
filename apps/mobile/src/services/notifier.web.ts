import type { Notifier } from './services';

export const notifier: Notifier = {
  available: false,
  allow: async () => false,
  replace: async () => {},
  pushToken: async () => undefined,
  stopPushes: async () => {},
  onPushToken: () => {},
  show: async () => {},
};
