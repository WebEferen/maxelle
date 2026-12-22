import * as SecureStore from 'expo-secure-store';
import type { Platform } from './services';

/** Keys and tokens stay on this phone: not in backups, not on a new device. */
const options: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export const secrets: Platform['secrets'] = {
  get: (name) => SecureStore.getItemAsync(name, options),
  set: (name, value) => SecureStore.setItemAsync(name, value, options),
  delete: (name) => SecureStore.deleteItemAsync(name, options),
};
