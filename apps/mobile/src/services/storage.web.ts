import type { Storage } from '../logic/store';

/** The web build is a preview for development and keeps its data unencrypted. */
export const storage: Storage = {
  read: async (key) => localStorage.getItem('maxelle.' + key),
  async write(entries) {
    for (const [key, value] of Object.entries(entries))
      if (value === null) localStorage.removeItem('maxelle.' + key);
      else localStorage.setItem('maxelle.' + key, value);
  },
};
export const encrypted = () => false;
