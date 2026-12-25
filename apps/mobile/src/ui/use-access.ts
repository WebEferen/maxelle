import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

/** What the system allows, read again each time the app comes to the front. */
export function useAccess<T>(read: () => Promise<T>): [T | undefined, () => Promise<T>] {
  const [value, setValue] = useState<T>();
  const refresh = useCallback(async () => {
    const next = await read();
    setValue(next);
    return next;
  }, [read]);
  useEffect(() => {
    void refresh().catch(() => {});
    const state = AppState.addEventListener('change', (next) => {
      if (next === 'active') void refresh().catch(() => {});
    });
    return () => state.remove();
  }, [refresh]);
  return [value, refresh];
}
