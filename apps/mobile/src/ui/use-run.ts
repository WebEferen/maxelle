import { useState } from 'react';

/** Runs something the person asked for and keeps what went wrong, to say it on the screen. */
export function useRun() {
  const [error, setError] = useState('');
  const run = async (action: () => Promise<unknown>) => {
    setError('');
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'That did not work.');
    }
  };
  return { error, setError, run };
}
