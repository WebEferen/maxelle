import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedProps,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import Svg, { Rect } from 'react-native-svg';
import { useReducedMotion } from './frame';

const Line = Animated.createAnimatedComponent(Rect);

/** Longer and fainter strokes behind a short bright one make the tail. They share the front. */
const tail = [
  { length: 90, opacity: 0.16 },
  { length: 56, opacity: 0.3 },
  { length: 26, opacity: 0.75 },
];

/**
 * A silver line that runs along the edge now and then. For the one thing on a screen that waits
 * for the person. It fills its parent.
 */
export function Glint({ radius, pause = 5500 }: { radius: number; pause?: number }) {
  const reduced = useReducedMotion();
  const [box, setBox] = useState({ width: 0, height: 0 });
  const run = useSharedValue(0);
  useEffect(() => {
    if (reduced) return;
    run.value = 0;
    run.value = withRepeat(
      withDelay(pause, withTiming(1, { duration: 2800, easing: Easing.inOut(Easing.quad) })),
      -1,
    );
    return () => {
      run.value = 0;
    };
  }, [reduced]);
  if (reduced) return null;
  const width = box.width - 1;
  const height = box.height - 1;
  const r = Math.min(radius, height / 2);
  const around = 2 * (width + height) - 8 * r + 2 * Math.PI * r;
  return (
    <View
      testID="glint"
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
      onLayout={({ nativeEvent: { layout } }) =>
        setBox({ width: layout.width, height: layout.height })
      }
    >
      {height > 0 ? (
        <Svg width={box.width} height={box.height}>
          {tail.map((part) => (
            <Stroke key={part.length} {...part} {...{ width, height, radius: r, around, run }} />
          ))}
        </Svg>
      ) : null}
    </View>
  );
}

function Stroke({
  length,
  opacity,
  width,
  height,
  radius,
  around,
  run,
}: {
  length: number;
  opacity: number;
  width: number;
  height: number;
  radius: number;
  around: number;
  run: SharedValue<number>;
}) {
  const moving = useAnimatedProps(() => ({
    strokeDashoffset: length - run.value * around,
    // Comes up at the start and is gone at the end, so nothing appears or stops at once.
    strokeOpacity: opacity * Math.min(1, 5 * Math.min(run.value, 1 - run.value)),
  }));
  return (
    <Line
      animatedProps={moving}
      x={0.5}
      y={0.5}
      width={width}
      height={height}
      rx={radius}
      fill="none"
      stroke="#f2f4f7"
      strokeWidth={1}
      strokeLinecap="round"
      strokeOpacity={0}
      strokeDasharray={[length, around - length]}
    />
  );
}
