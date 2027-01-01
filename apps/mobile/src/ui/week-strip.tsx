import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { dayName, shiftDay } from '../logic/views';
import { useReducedMotion } from './reduced-motion';
import { T } from './text';
import { colors, fonts } from './theme';

const slide = { damping: 26, stiffness: 240, mass: 0.7, overshootClamping: true };

const mondayOf = (day: string) => shiftDay(day, -((new Date(day + 'T12:00:00').getDay() + 6) % 7));
const weeksBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / (7 * 86_400_000));

/** The days of a week. A finger pulls the weeks past and lets go on the next or previous one. */
export function WeekStrip({
  day,
  today,
  onDay,
}: {
  day: string;
  today: string;
  onDay: (day: string) => void;
}) {
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(useWindowDimensions().width);
  // Every week keeps its own place in one long row, so nothing jumps when the week changes.
  const [first] = useState(() => mondayOf(day));
  const week = weeksBetween(first, mondayOf(day));
  const spot = useSharedValue(week);
  const from = useSharedValue(week);
  useEffect(() => {
    spot.value = reduced ? week : withSpring(week, slide);
  }, [week, reduced]);

  const before = shiftDay(day, -7);
  const after = shiftDay(day, 7);
  const pan = usePanGesture({
    testID: 'week-slide',
    // A tap stays a tap, and a finger going up or down scrolls the page.
    activeOffsetX: [-10, 10],
    failOffsetY: [-12, 12],
    onActivate: () => {
      from.value = spot.value;
    },
    onUpdate: (event) => {
      const at = from.value - event.translationX / width;
      spot.value = Math.min(week + 1, Math.max(week - 1, at));
    },
    onDeactivate: (event) => {
      // A short flick counts as much as a long pull.
      const pulled = -(event.translationX + event.velocityX * 0.15) / width;
      const step = event.canceled || Math.abs(pulled) < 0.3 ? 0 : Math.sign(pulled);
      spot.value = reduced ? week + step : withSpring(week + step, slide);
      if (step) scheduleOnRN(onDay, step > 0 ? after : before);
    },
  });
  const row = useAnimatedStyle(() => ({ transform: [{ translateX: -spot.value * width }] }));

  return (
    <GestureDetector gesture={pan}>
      <View
        collapsable={false}
        onLayout={({ nativeEvent: { layout } }) => setWidth(layout.width || width)}
        style={styles.strip}
      >
        <Animated.View style={row}>
          {[week - 1, week, week + 1].map((index) => (
            <Week
              key={index}
              monday={shiftDay(first, index * 7)}
              day={shiftDay(day, (index - week) * 7)}
              today={today}
              current={index === week}
              left={index * width}
              onDay={onDay}
            />
          ))}
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

function Week({
  monday,
  day,
  today,
  current,
  left,
  onDay,
}: {
  monday: string;
  day: string;
  today: string;
  current: boolean;
  left: number;
  onDay: (day: string) => void;
}) {
  return (
    <View
      {...(current ? { accessibilityRole: 'tablist' as const } : {})}
      accessibilityElementsHidden={!current}
      importantForAccessibility={current ? 'auto' : 'no-hide-descendants'}
      aria-hidden={!current}
      pointerEvents={current ? 'auto' : 'none'}
      style={[styles.week, { left }, !current && styles.aside]}
    >
      {Array.from({ length: 7 }, (_, index) => shiftDay(monday, index)).map((key) => {
        const active = key === day;
        return (
          <Pressable
            key={key}
            accessibilityRole="tab"
            accessibilityLabel={dayName(key, { weekday: 'long', month: 'long', day: 'numeric' })}
            accessibilityState={{ selected: active }}
            aria-selected={active}
            focusable={current}
            onPress={() => onDay(key)}
            style={[styles.day, active && styles.active]}
          >
            <T kind="small" maxFontSizeMultiplier={1.4}>
              {dayName(key, { weekday: 'narrow' })}
            </T>
            <T maxFontSizeMultiplier={1.4} style={{ fontFamily: fonts.display, fontSize: 18 }}>
              {Number(key.slice(8))}
            </T>
            <View style={[styles.today, key !== today && { opacity: 0 }]} />
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  strip: { marginHorizontal: -8, overflow: 'hidden' },
  week: { flexDirection: 'row', gap: 2 },
  aside: { position: 'absolute', top: 0, width: '100%' },
  day: {
    flex: 1,
    minHeight: 62,
    paddingVertical: 6,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  active: {
    borderColor: 'rgba(255, 255, 255, 0.25)',
    borderTopColor: 'rgba(255, 255, 255, 0.6)',
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
  },
  today: { width: 5, height: 5, borderRadius: 3, backgroundColor: colors.ink },
});
