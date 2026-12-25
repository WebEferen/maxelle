import { calendar } from './calendar';
import { getRandomBytes } from 'expo-crypto';
import { fetch } from 'expo/fetch';
import * as WebBrowser from 'expo-web-browser';
import { AppState } from 'react-native';
import { files } from './files';
import { notifier } from './notifier';
import { secrets } from './secrets';
import type { Platform } from './services';
import { speech } from './speech';
import { encrypted, storage } from './storage';

export const platform: Platform = {
  storage,
  encrypted,
  secrets,
  notifier,
  files,
  speech,
  calendar,
  async authorize(url, redirectUri) {
    const result = await WebBrowser.openAuthSessionAsync(url, redirectUri);
    return result.type === 'success' ? result.url : undefined;
  },
  random: (size) => getRandomBytes(size),
  fetch: (url, init) => fetch(url, init as Parameters<typeof fetch>[1]),
  syncAvailable: true,
  redirectUri: 'maxelle://sign-in',
  visible: () => AppState.currentState === 'active',
  onVisible: (listener) =>
    void AppState.addEventListener('change', (next) => {
      if (next !== 'inactive') listener(next === 'active');
    }),
};
