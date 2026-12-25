import { useSyncExternalStore } from 'react';
import { useServices } from '../services/context';

export function usePlaces() {
  const { places } = useServices();
  return useSyncExternalStore(places.subscribe, places.snapshot, places.snapshot);
}
