import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { Services } from './services';

const Context = createContext<Services | null>(null);

export function ServicesProvider({
  services,
  children,
}: {
  services: Services;
  children: ReactNode;
}) {
  return <Context.Provider value={services}>{children}</Context.Provider>;
}

export function useServices(): Services {
  const services = useContext(Context);
  if (!services) throw new Error('No services.');
  return services;
}

export function useStore() {
  const { store } = useServices();
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}
export const useWorkspace = () => useStore().workspace;

export function useReplies() {
  const { replier } = useServices();
  return useSyncExternalStore(replier.subscribe, replier.snapshot, replier.snapshot);
}
export function useCloud() {
  const { cloud } = useServices();
  return useSyncExternalStore(cloud.subscribe, cloud.snapshot, cloud.snapshot);
}
export function usePhone() {
  const { phone } = useServices();
  return useSyncExternalStore(phone.subscribe, phone.snapshot, phone.snapshot);
}
export function useFollowed() {
  const { following } = useServices().glance;
  return useSyncExternalStore(following.subscribe, following.snapshot, following.snapshot);
}
export function useComputers() {
  const { computers } = useServices();
  return useSyncExternalStore(computers.subscribe, computers.snapshot, computers.snapshot);
}
export function useFetching() {
  const { fetcher } = useServices();
  return useSyncExternalStore(fetcher.subscribe, fetcher.snapshot, fetcher.snapshot);
}
