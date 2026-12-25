import { calendar } from './calendar';
import { getRandomBytes } from 'expo-crypto';
import { fetch } from 'expo/fetch';
import * as WebBrowser from 'expo-web-browser';
import { AppState } from 'react-native';
import { access } from './access';
import { files } from './files';
import { glance } from './glance';
import { notifier } from './notifier';
import { places } from './places';
import { secrets } from './secrets';
import type { Platform } from './services';
import { speech } from './speech';
import { encrypted, storage } from './storage';

export const platform: Platform = {
  storage,
  encrypted,
  secrets,
  notifier,
  places,
  access,
  glance,
  files,
  speech,
  calendar,
  async authorize(url, redirectUri) {
    const result = await WebBrowser.openAuthSessionAsync(url, redirectUri);
    return result.type === 'success' ? result.url : undefined;
  },
  random: (size) => getRandomBytes(size),
  fetch: (url, init) => fetch(url, init as Parameters<typeof fetch>[1]),
  socket: (url) => new WebSocket(url),
  syncAvailable: true,
  redirectUri: 'maxelle://sign-in',
  visible: () => AppState.currentState === 'active',
  onVisible: (listener) =>
    void AppState.addEventListener('change', (next) => {
      if (next !== 'inactive') listener(next === 'active');
    }),
};
