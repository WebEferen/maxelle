import type { Tabs } from 'expo-router/tabs';
import { useState } from 'react';
import { Image, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type SharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import type { IconName } from '../../../../packages/design-system/icons';
import { useKeyboardOpen } from './floating';
import { useReducedMotion } from './frame';
import { Icon } from './icon';
import { Surface } from './surface';
import { tabAt, tabWidths } from './tab-layout';
import { T } from './text';

const tabs: Record<string, { label: string; icon?: IconName }> = {
  index: { label: 'Home' },
  activity: { label: 'Activity', icon: 'activity' },
  chats: { label: 'Chats', icon: 'chats' },
  plan: { label: 'Plan', icon: 'calendar' },
  team: { label: 'Team', icon: 'team' },
};

type BarProps = Parameters<NonNullable<React.ComponentProps<typeof Tabs>['tabBar']>>[0];
const settle = { damping: 18, stiffness: 260, mass: 0.6 };
const widen = { ...settle, overshootClamping: true };
const pad = 4;

export function TabBar({ state, emitter, navigateToTab }: BarProps) {
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const keyboard = useKeyboardOpen();
  // The wrap, the glass edge and the padding of the row, from both sides.
  const inner = useWindowDimensions().width - 2 * (14 + 1 + pad);
  const count = state.routes.length;
  const active = state.index;
  const finger = useSharedValue(0);
  const under = useSharedValue(-1);
  const held = useSharedValue(0);

  const open = (index: number) => {
    const route = state.routes[index];
    if (!route) return;
    const event = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
    if (state.index !== index && !event.defaultPrevented) navigateToTab(route.key);
  };

  const follow = (x: number, y: number) => {
    'worklet';
    finger.value = x;
    // A finger taken well above the bar chooses nothing.
    if (y < -60) under.value = -1;
    // Read against the widths as they are now, so the tab under the finger keeps it as it grows.
    else under.value = tabAt(tabWidths(inner, count, [active]), x - pad);
  };

  const pan = usePanGesture({
    testID: 'tab-slide',
    // A tap stays a tap: only sliding starts this.
    activeOffsetX: [-8, 8],
    onActivate: (event) => {
      held.value = withSpring(1, settle);
      follow(event.x, event.y);
    },
    onUpdate: (event) => {
      follow(event.x, event.y);
    },
    onDeactivate: (event) => {
      if (!event.canceled && under.value >= 0) scheduleOnRN(open, under.value);
    },
    onFinalize: () => {
      under.value = -1;
      held.value = withSpring(0, settle);
    },
  });

  const lens = useAnimatedStyle(() => ({
    opacity: reduced ? 0 : held.value,
    transform: [
      { translateX: finger.value - 30 },
      { translateY: -8 * held.value },
      { scale: 0.8 + 0.4 * held.value },
    ],
  }));

  if (keyboard) return null;
  return (
    <View
      pointerEvents="box-none"
      style={[styles.wrap, { paddingBottom: Math.max(insets.bottom, 12) }]}
    >
      <Surface radius={32}>
        <GestureDetector gesture={pan}>
          <View style={styles.bar} accessibilityRole="tablist" collapsable={false}>
            <Animated.View pointerEvents="none" style={[styles.lens, lens]} />
            {state.routes.map((route, index) => {
              const tab = tabs[route.name];
              if (!tab) return null;
              return (
                <Tab
                  key={route.key}
                  index={index}
                  {...tab}
                  inner={inner}
                  count={count}
                  current={active}
                  reduced={reduced}
                  finger={finger}
                  held={held}
                  onPress={() => open(index)}
                />
              );
            })}
          </View>
        </GestureDetector>
      </Surface>
    </View>
  );
}

function Tab({
  index,
  label,
  icon,
  inner,
  count,
  current,
  reduced,
  finger,
  held,
  onPress,
}: {
  index: number;
  label: string;
  icon?: IconName;
  inner: number;
  count: number;
  current: number;
  reduced: boolean;
  finger: SharedValue<number>;
  held: SharedValue<number>;
  onPress: () => void;
}) {
  const active = current === index;
  // Widths follow the active tab alone. Focus, a press and a sliding finger only magnify.
  const width = tabWidths(inner, count, [current])[index]!;
  const [focused, setFocused] = useState(false);
  const [pressed, setPressed] = useState(false);
  const still = !reduced && (focused || pressed) ? 1.2 : 1;

  const room = useAnimatedStyle(() => ({
    width: reduced ? width : withSpring(width, widen),
  }));
  const name = useAnimatedStyle(() => {
    // The icon, the gap and the air at both ends take 40 points of the active tab.
    const maxWidth = active ? width - 40 : 0;
    const marginLeft = active ? 6 : 0;
    const opacity = active ? 1 : 0;
    return reduced
      ? { maxWidth, marginLeft, opacity }
      : {
          maxWidth: withSpring(maxWidth, widen),
          marginLeft: withSpring(marginLeft, widen),
          opacity: withSpring(opacity, widen),
        };
  });
  // The one under the finger grows the most and its neighbours less, as on the desktop dock.
  const glass = useAnimatedStyle(() => {
    const widths = tabWidths(inner, count, [current]);
    let centre = pad + widths[index]! / 2;
    for (let before = 0; before < index; before++) centre += widths[before]!;
    const away = Math.abs(finger.value - centre) / 64;
    const near =
      reduced || away >= 2 ? 0 : held.value * (0.5 + 0.5 * Math.cos((Math.PI * away) / 2));
    const scale = Math.max(still, 1 + 0.4 * near);
    return {
      transform: [
        { translateY: -20 * near },
        { scale: reduced || held.value > 0 ? scale : withSpring(scale, settle) },
      ],
    };
  });

  return (
    <Animated.View testID={'tab-slot-' + index} style={[{ width }, room]}>
      <Pressable
        accessibilityRole="tab"
        accessibilityLabel={label}
        accessibilityState={{ selected: active }}
        aria-selected={active}
        onPress={onPress}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        style={[styles.tab, active && styles.active, focused && styles.ring]}
      >
        <Animated.View style={[styles.content, glass]}>
          {icon ? (
            <Icon name={icon} size={22} color={active ? '#ffffff' : '#dddddd'} />
          ) : (
            <Image
              source={require('../../assets/head.png')}
              accessible={false}
              style={{ width: 23, height: 23 }}
            />
          )}
          <Animated.View
            testID={'tab-name-' + index}
            style={[
              styles.name,
              { maxWidth: active ? width - 40 : 0, opacity: active ? 1 : 0 },
              name,
            ]}
          >
            <T kind="small" maxFontSizeMultiplier={1.2} numberOfLines={1} style={styles.label}>
              {label}
            </T>
          </Animated.View>
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 14,
    paddingTop: 6,
  },
  bar: { flexDirection: 'row', padding: pad },
  tab: {
    height: 52,
    borderRadius: 26,
    borderWidth: 1,
    borderColor: 'transparent',
    justifyContent: 'center',
  },
  content: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  name: { overflow: 'hidden', flexShrink: 1 },
  label: { fontSize: 12, lineHeight: 16, color: '#ffffff' },
  lens: {
    position: 'absolute',
    left: 0,
    top: 4,
    width: 60,
    height: 52,
    borderRadius: 26,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.22)',
    borderTopColor: 'rgba(255, 255, 255, 0.55)',
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
  },
  active: {
    borderColor: 'rgba(255, 255, 255, 0.25)',
    borderTopColor: 'rgba(255, 255, 255, 0.6)',
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
  },
  ring: { borderWidth: 2, borderColor: '#ffffff', borderTopColor: '#ffffff' },
});
