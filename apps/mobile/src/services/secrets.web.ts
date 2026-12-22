import type { Platform } from './services';

/** The web build is a preview for development. Keys last only as long as the tab. */
export const secrets: Platform['secrets'] = {
  get: async (name) => sessionStorage.getItem('maxelle.' + name),
  set: async (name, value) => sessionStorage.setItem('maxelle.' + name, value),
  delete: async (name) => sessionStorage.removeItem('maxelle.' + name),
};
