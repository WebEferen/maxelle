import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduced);
    const change = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => change.remove();
  }, []);
  return reduced;
}
