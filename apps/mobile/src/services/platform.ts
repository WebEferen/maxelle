import { getRandomBytes } from 'expo-crypto';
import { fetch } from 'expo/fetch';
import * as WebBrowser from 'expo-web-browser';
import { AppState } from 'react-native';
import { cloud } from '../../../../packages/sync/cloud';
import { files } from './files';
import { notifier } from './notifier';
import { secrets } from './secrets';
import type { Platform } from './services';
import { encrypted, storage } from './storage';

export const platform: Platform = {
  storage,
  encrypted,
  secrets,
  notifier,
  files,
  async authorize(url, redirectUri) {
    const result = await WebBrowser.openAuthSessionAsync(url, redirectUri);
    return result.type === 'success' ? result.url : undefined;
  },
  random: (size) => getRandomBytes(size),
  fetch: (url, init) => fetch(url, init as Parameters<typeof fetch>[1]),
  clientId: cloud.clerk.mobileClient,
  redirectUri: 'maxelle://sign-in',
  visible: () => AppState.currentState === 'active',
};
