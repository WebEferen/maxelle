import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { Round } from './controls';
import { useReducedMotion } from './reduced-motion';
import { colors, target } from './theme';

export function DictationButton({
  listening,
  level,
  onPress,
}: {
  listening: boolean;
  level: number;
  onPress: () => void;
}) {
  const reduced = useReducedMotion();
  const loud = useSharedValue(0);
  useEffect(() => {
    loud.value = withTiming(level, { duration: 160 });
  }, [level]);
  const ring = useAnimatedStyle(() => ({ transform: [{ scale: 1 + 0.22 * loud.value }] }));
  return (
    <View>
      {listening && !reduced ? (
        <Animated.View testID="level" pointerEvents="none" style={[styles.ring, ring]} />
      ) : null}
      <Round
        icon="mic"
        label={listening ? 'Stop dictation' : 'Dictate'}
        solid={listening}
        onPress={onPress}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  ring: {
    position: 'absolute',
    width: target,
    height: target,
    borderRadius: target / 2,
    borderWidth: 2,
    borderColor: colors.muted,
  },
});
