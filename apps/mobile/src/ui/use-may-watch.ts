import { mayWatch } from '@maxelle/core';
import { useEffect, useState } from 'react';
import { usePhone, useServices, useWorkspace } from '../services/context';

/** Whether a computer this phone is paired with lets it watch. Unknown until it was checked. */
export function useMayWatch(): boolean | undefined {
  const { approvalKeys } = useServices();
  const { approvers } = usePhone();
  const { live } = useWorkspace();
  const [may, setMay] = useState<boolean>();
  useEffect(() => {
    let current = true;
    void approvalKeys()
      .then((keys) => Promise.all(keys.map((key) => mayWatch({ live }, key))))
      .then((found) => current && setMay(found.includes(true)));
    return () => void (current = false);
  }, [approvalKeys, approvers, live]);
  return may;
}
