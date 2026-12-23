import { Stack } from 'expo-router/stack';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { ServicesProvider, useStore } from '../services/context';
import type { Services } from '../services/services';
import { Button, Empty } from './controls';
import { colors } from './theme';

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduced);
    const change = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => change.remove();
  }, []);
  return reduced;
}

/** Nothing shows before the data on this phone is open, and a failure to open it says so. */
export function Gate({
  ready,
  retry,
  children,
}: {
  ready: boolean;
  retry: () => void;
  children: React.ReactNode;
}) {
  const { status, error } = useStore();
  if (status === 'error')
    return (
      <View style={{ flex: 1, justifyContent: 'center', backgroundColor: colors.background }}>
        <Empty title="Maxelle could not open" text={error}>
          <Button label="Try again" onPress={retry} />
        </Empty>
      </View>
    );
  if (!ready || status === 'loading')
    return (
      <View style={{ flex: 1, justifyContent: 'center', backgroundColor: colors.background }}>
        <ActivityIndicator color={colors.ink} accessibilityLabel="Opening Maxelle" />
      </View>
    );
  return children;
}

export function Frame({ services, ready }: { services: Services; ready: boolean }) {
  const reduced = useReducedMotion();
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ServicesProvider services={services}>
        <Gate ready={ready} retry={() => void services.start()}>
          <Stack
            screenOptions={{
              headerShown: false,
              contentStyle: { backgroundColor: colors.background },
              animation: reduced ? 'none' : 'default',
            }}
          />
        </Gate>
      </ServicesProvider>
    </GestureHandlerRootView>
  );
}
