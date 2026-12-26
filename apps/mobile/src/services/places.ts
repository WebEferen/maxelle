import { getRandomBytes } from 'expo-crypto';
import * as Location from 'expo-location';
import { requireOptionalNativeModule } from 'expo-modules-core';
import * as SecureStore from 'expo-secure-store';
import { deleteDatabaseAsync, openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import { Linking, Platform as System } from 'react-native';
import type { Found, Nearby, PlaceAlarm, PlacesPlatform } from '../logic/places';

interface Native {
  /** iOS only. */
  pending?(): Promise<string[]>;
  add?(alarm: PlaceAlarm): Promise<void>;
  cancel?(ids: string[]): Promise<void>;
  /** Android only: the address search of the system needs no permission of its own. */
  find?(address: string): Promise<Found | null>;
  /** iOS only. */
  nearby?(query: string, latitude: number, longitude: number): Promise<Nearby[]>;
}
const native = requireOptionalNativeModule<Native>('MaxellePlaces');

const file = 'signals.db';
/** Readable after the first unlock, unlike the other keys, for work a later phase does locked. */
const options: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

let database: Promise<SQLiteDatabase> | undefined;
async function open(): Promise<SQLiteDatabase> {
  let key = await SecureStore.getItemAsync('signals', options);
  if (!key) {
    key = Array.from(getRandomBytes(32), (byte) => byte.toString(16).padStart(2, '0')).join('');
    await SecureStore.setItemAsync('signals', key, options);
  }
  const db = await openDatabaseAsync(file);
  await db.execAsync(`PRAGMA key = "x'${key}'"`);
  await db.execAsync('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  return db;
}
const connect = () =>
  (database ??= open().catch((error: unknown) => {
    database = undefined;
    throw error;
  }));

const granted = (response: Location.LocationPermissionResponse) =>
  response.granted ? ('on' as const) : response.canAskAgain ? ('ask' as const) : ('off' as const);

export const places: PlacesPlatform = {
  system: System.OS === 'ios' ? 'ios' : 'android',
  reminds: System.OS === 'ios' && !!native?.add,
  vault: {
    async read() {
      const row = await (
        await connect()
      ).getFirstAsync<{ value: string }>("SELECT value FROM kv WHERE key = 'places'");
      return row?.value ?? null;
    },
    async write(value) {
      await (
        await connect()
      ).runAsync("INSERT OR REPLACE INTO kv (key, value) VALUES ('places', ?)", value);
    },
    async erase() {
      if (database) await (await database).closeAsync();
      database = undefined;
      await deleteDatabaseAsync(file);
      await SecureStore.deleteItemAsync('signals', options);
    },
  },
  permission: async () => granted(await Location.getForegroundPermissionsAsync()),
  ask: async () => (await Location.requestForegroundPermissionsAsync()).granted,
  async here() {
    const { coords } = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.High,
    });
    return {
      latitude: coords.latitude,
      longitude: coords.longitude,
      accuracy: coords.accuracy ?? Infinity,
    };
  },
  async find(address) {
    if (native?.find) return (await native.find(address)) ?? undefined;
    const [first] = await Location.geocodeAsync(address);
    if (!first) return undefined;
    const [about] = await Location.reverseGeocodeAsync(first).catch(() => []);
    const street = [about?.street, about?.streetNumber].filter(Boolean).join(' ');
    return {
      latitude: first.latitude,
      longitude: first.longitude,
      label:
        [street || about?.name, about?.city, about?.country].filter(Boolean).join(', ') ||
        `${first.latitude.toFixed(4)}, ${first.longitude.toFixed(4)}`,
    };
  },
  ...(native?.nearby
    ? {
        nearby: (query: string, latitude: number, longitude: number) =>
          native.nearby!(query, latitude, longitude),
      }
    : {}),
  pending: async () => (await native?.pending?.()) ?? [],
  add: async (alarm) => void (await native?.add?.(alarm)),
  cancel: async (ids) => void (await native?.cancel?.(ids)),
  open: async (url) => void (await Linking.openURL(url)),
};
