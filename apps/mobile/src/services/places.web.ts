import type { PlacesPlatform } from '../logic/places';

/** The web build is a preview for development: names show, points and reminders do not work. */
export const places: PlacesPlatform = {
  system: 'web',
  reminds: false,
  vault: {
    read: async () => sessionStorage.getItem('maxelle.places'),
    write: async (value) => sessionStorage.setItem('maxelle.places', value),
    erase: async () => sessionStorage.removeItem('maxelle.places'),
  },
  permission: async () => 'off',
  ask: async () => false,
  here: async () => {
    throw new Error('Places work in the phone app.');
  },
  find: async () => undefined,
  pending: async () => [],
  add: async () => {},
  cancel: async () => {},
  open: async (url) => void window.open(url, '_blank', 'noopener'),
};
