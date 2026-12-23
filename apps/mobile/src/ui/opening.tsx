import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { FadeOut } from 'react-native-reanimated';
import { useStore } from '../services/context';
import { Pixels } from './pixel-portrait';
import { useReducedMotion } from './reduced-motion';
import { colors } from './theme';

const gather = 1.2;
const phase = (seconds: number) => Math.max(0, 1 - seconds / gather);

/** Covers the app while it opens: the pixels gather into Maxelle, then it fades. */
export function Opening({ ready }: { ready: boolean }) {
  const reduced = useReducedMotion();
  const { status } = useStore();
  const [live, setLive] = useState(false);
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    // Without a way to draw the pixels it must not stand in front of the app.
    const wait = setTimeout(() => setSeen(true), reduced ? 0 : live ? gather * 1000 + 150 : 2600);
    return () => clearTimeout(wait);
  }, [live, reduced]);

  if (status === 'error' || (seen && ready && status !== 'loading')) return null;
  return (
    <Animated.View
      testID="opening"
      exiting={reduced ? undefined : FadeOut.duration(350)}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={() => SplashScreen.hide()}
      style={[StyleSheet.absoluteFill, styles.cover]}
    >
      <Pixels
        size={260}
        phaseOf={phase}
        onLive={() => setLive(true)}
        {...(reduced ? {} : { waiting: null })}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  cover: { justifyContent: 'center', backgroundColor: colors.background },
});
