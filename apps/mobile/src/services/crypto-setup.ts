import { getRandomValues, randomUUID } from 'expo-crypto';
import { installCrypto } from '../logic/webcrypto';

installCrypto(globalThis, {
  getRandomValues: <T extends Uint8Array>(array: T) =>
    getRandomValues(array as unknown as Uint8Array<ArrayBuffer>) as unknown as T,
  randomUUID,
});
