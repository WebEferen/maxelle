import { useEffect } from 'react';
import { View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { useReducedMotion } from './reduced-motion';
import { colors } from './theme';

/** Lines of text that are not here yet. They stand still when motion is turned down. */
export function Shimmer({ label, lines = 5 }: { label: string; lines?: number }) {
  const reduced = useReducedMotion();
  const light = useSharedValue(1);
  useEffect(() => {
    light.value = reduced ? 1 : withRepeat(withTiming(0.4, { duration: 900 }), -1, true);
  }, [reduced]);
  const pulse = useAnimatedStyle(() => ({ opacity: light.value }));
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label}>
      <Animated.View style={[{ gap: 12 }, pulse]}>
        {Array.from({ length: lines }, (_, line) => (
          <View
            key={line}
            style={{
              height: 12,
              borderRadius: 6,
              backgroundColor: colors.raised,
              width: `${[92, 78, 86, 64][line % 4]!}%`,
            }}
          />
        ))}
      </Animated.View>
    </View>
  );
}
