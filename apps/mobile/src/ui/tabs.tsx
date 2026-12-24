import type { Tabs } from 'expo-router/tabs';
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useState } from 'react';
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
import { planTint, usePlan } from './plan';
import { Lens, Surface } from './surface';
import { tabAt, tabShare, tabWidths } from './tab-layout';
import { T } from './text';

const tabs: Record<string, { label: string; icon?: IconName }> = {
  index: { label: 'Home' },
  activity: { label: 'Activity', icon: 'activity' },
  chats: { label: 'Chats', icon: 'chats' },
  documents: { label: 'Documents', icon: 'documents' },
  plan: { label: 'Plan', icon: 'calendar' },
  team: { label: 'Team', icon: 'team' },
};

type BarProps = Parameters<NonNullable<React.ComponentProps<typeof Tabs>['tabBar']>>[0];
const settle = { damping: 18, stiffness: 260, mass: 0.6 };
/** Never past the tab it goes to, so the row keeps its width all the way. */
const slide = { damping: 24, stiffness: 240, mass: 0.7, overshootClamping: true };
const pad = 4;

export function TabBar({ state, emitter, navigateToTab }: BarProps) {
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const tint = planTint[usePlan()];
  const keyboard = useKeyboardOpen();
  // The wrap, the glass edge and the padding of the row, from both sides.
  const inner = useWindowDimensions().width - 2 * (14 + 1 + pad);
  const count = state.routes.length;
  const active = state.index;
  const finger = useSharedValue(0);
  const under = useSharedValue(-1);
  const held = useSharedValue(0);
  // One value moves the highlight and the widths together, so they always add up to the row.
  const spot = useSharedValue(active);
  useEffect(() => {
    spot.value = reduced ? active : withSpring(active, slide);
  }, [active, reduced]);
  const wide = tabWidths(inner, count, [0])[0]!;
  const narrow = tabWidths(inner, count, [0])[1] ?? 0;
  const pill = useAnimatedStyle(() => ({ transform: [{ translateX: spot.value * narrow }] }));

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
      role="navigation"
      pointerEvents="box-none"
      style={[styles.wrap, { paddingBottom: Math.max(insets.bottom, 12) }]}
    >
      <Surface radius={32} clear>
        {tint ? (
          <LinearGradient
            testID="plan-tint"
            pointerEvents="none"
            colors={[`rgba(${tint}, 0.16)`, `rgba(${tint}, 0.03)`, `rgba(${tint}, 0.1)`]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={[StyleSheet.absoluteFill, { borderRadius: 32 }]}
          />
        ) : null}
        <GestureDetector gesture={pan}>
          <View style={styles.bar} accessibilityRole="tablist" collapsable={false}>
            <Animated.View pointerEvents="none" style={[styles.pill, { width: wide }, pill]}>
              <Lens radius={26} />
            </Animated.View>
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
                  spot={spot}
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
  spot,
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
  spot: SharedValue<number>;
  reduced: boolean;
  finger: SharedValue<number>;
  held: SharedValue<number>;
  onPress: () => void;
}) {
  const active = current === index;
  // Widths follow the highlight alone. Focus, a press and a sliding finger only magnify.
  const open = tabWidths(inner, count, [index])[index]!;
  const shut = tabWidths(inner, count, [count > 1 && index === 0 ? 1 : 0])[index]!;
  const [focused, setFocused] = useState(false);
  const [pressed, setPressed] = useState(false);
  const still = !reduced && (focused || pressed) ? 1.2 : 1;

  const room = useAnimatedStyle(() => ({
    width: shut + (open - shut) * tabShare(spot.value, index),
  }));
  const name = useAnimatedStyle(() => {
    const share = tabShare(spot.value, index);
    // The icon, the gap and the air at both ends take 36 points of the active tab.
    return { maxWidth: share * (open - 36), marginLeft: 6 * share, opacity: share * share };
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
    <Animated.View testID={'tab-slot-' + index} style={room}>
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
        style={[styles.tab, focused && styles.ring]}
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
          <Animated.View testID={'tab-name-' + index} style={[styles.name, name]}>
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
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
  },
  pill: {
    position: 'absolute',
    left: pad,
    top: pad,
    height: 52,
  },
  ring: { borderWidth: 2, borderColor: '#ffffff', borderTopColor: '#ffffff' },
});
