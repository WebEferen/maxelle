import { useEffect, useState } from 'react';
import { useCloud, useServices } from '../services/context';

/** Whether a bot can be sent into a meeting. False until the service said so. */
export function useMeetingBot(): boolean {
  const { account } = useServices();
  const { state, last, plan } = useCloud();
  // After a sync went through, so a sign-in that no longer works is told by syncing alone.
  const synced = state === 'on' && !!last && plan !== 'basic';
  const [may, setMay] = useState(false);
  useEffect(() => {
    let current = true;
    if (synced)
      void account
        .meetingBot()
        .then((found) => current && setMay(found))
        .catch(() => {});
    return () => void (current = false);
  }, [account, synced]);
  return synced && may;
}
