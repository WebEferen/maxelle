import { Camera } from 'expo-camera';
import * as Notifications from 'expo-notifications';
import type { Access } from '../logic/permissions';

const of = (response: { granted: boolean; canAskAgain: boolean }): Access =>
  response.granted ? 'on' : response.canAskAgain ? 'ask' : 'off';

/** What the system says now. Reading asks nothing. */
export const access = {
  notifications: async () => of(await Notifications.getPermissionsAsync()),
  microphone: async () => of(await Camera.getMicrophonePermissionsAsync()),
};
