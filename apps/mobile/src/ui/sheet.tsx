import { useImperativeHandle, useRef, type ComponentRef, type ReactNode, type Ref } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import {
  GestureDetector,
  GestureHandlerRootView,
  useNativeGesture,
  usePanGesture,
} from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  interpolate,
  Keyframe,
  SlideInDown,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { useReducedMotion } from './frame';
import type { Origin } from './origin';
import { Surface } from './surface';

const grow = new Keyframe({
  0: { opacity: 0, transform: [{ translateX: -90 }, { translateY: 110 }, { scale: 0.4 }] },
  100: { opacity: 1, transform: [{ translateX: 0 }, { translateY: 0 }, { scale: 1 }] },
});

/** Pulled this far down, or let go this fast, a sheet closes. */
const far = 90;
const fast = 700;
const radius = 30;

export interface SheetHandle {
  close(): void;
}

/** For rows and buttons of a sheet: closes it the way a tap outside does. */
export function useSheet(onClose: () => void) {
  const ref = useRef<SheetHandle>(null);
  return { ref, close: () => (ref.current ? ref.current.close() : onClose()) };
}

/**
 * A glass panel from the bottom. A pull down, a tap outside, Escape and the back gesture close it.
 * With an origin it grows out of that place as a drop of glass, and shrinks back into it.
 */
export function Sheet({
  onClose,
  children,
  corner = false,
  origin,
  ref,
}: {
  onClose: () => void;
  children: ReactNode;
  /** A narrow menu that grows from the lower left. */
  corner?: boolean;
  origin?: Origin | undefined;
  /** To close it the same way from a row inside. */
  ref?: Ref<SheetHandle>;
}) {
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const bubble = !!origin && !reduced;
  const pulled = useSharedValue(0);
  const scrolled = useSharedValue(0);
  const from = useSharedValue(0);
  const base = useSharedValue(0);
  /** From the drop at the origin, 0, to the whole panel, 1. */
  const open = useSharedValue(0);
  const box = useSharedValue<Origin | null>(null);
  const panel = useRef<ComponentRef<typeof View>>(null);
  const opened = useRef(false);
  const leaving = useRef(false);

  const measure = (then: () => void) =>
    panel.current?.measureInWindow((x, y, width, height) => {
      box.value = { x, y: y - pulled.value, width, height };
      then();
    });
  const close = () => {
    if (!bubble || !box.value) return onClose();
    if (leaving.current) return;
    leaving.current = true;
    measure(() => {
      pulled.value = withTiming(0, { duration: 220 });
      open.value = withSpring(
        0,
        { duration: 260, dampingRatio: 1, overshootClamping: true },
        () => {
          'worklet';
          scheduleOnRN(onClose);
        },
      );
    });
  };
  useImperativeHandle(ref, () => ({ close }));

  const list = useNativeGesture({});
  const pull = usePanGesture({
    testID: 'sheet-pull',
    activeOffsetY: 10,
    failOffsetX: [-24, 24],
    // The list keeps scrolling. The sheet moves only when the list is at its top.
    simultaneousWith: list,
    onActivate: () => {
      from.value = scrolled.value;
      // A pull that catches the sheet on its way back goes on from there.
      base.value = pulled.value;
    },
    onUpdate: (event) => {
      pulled.value = from.value > 0 ? 0 : Math.max(0, base.value + event.translationY);
    },
    onDeactivate: (event) => {
      if (from.value > 0) return;
      if (event.translationY > far || event.velocityY > fast) {
        if (!bubble && !reduced) pulled.value = withTiming(700, { duration: 200 });
        scheduleOnRN(close);
      } else pulled.value = reduced ? 0 : withSpring(0, { damping: 20, stiffness: 240 });
    },
  });
  const down = useAnimatedStyle(() => ({ transform: [{ translateY: pulled.value }] }));
  const dim = useAnimatedStyle(() => ({ opacity: bubble ? Math.min(1, open.value) : 1 }));
  const drop = useAnimatedStyle(() => {
    const to = box.value;
    // Reduced motion is known only after the first frame, so what that frame hid has to come back.
    if (!bubble)
      return { opacity: 1, left: 0, top: 0, right: 0, bottom: 0, borderWidth: 0, borderRadius: 0 };
    if (!to) return { opacity: 0 };
    const rest = 1 - open.value;
    return {
      opacity: Math.min(1, open.value * 5),
      left: (origin.x - to.x) * rest,
      top: (origin.y - to.y) * rest,
      right: (to.x + to.width - origin.x - origin.width) * rest,
      bottom: (to.y + to.height - origin.y - origin.height) * rest,
      borderRadius: interpolate(
        open.value,
        [0, 1],
        [Math.min(origin.width, origin.height) / 2, radius],
        Extrapolation.CLAMP,
      ),
      borderWidth: rest > 0.01 ? 1 : 0,
      borderColor: 'rgba(255, 255, 255, 0.2)',
      overflow: 'hidden',
    };
  });
  // The content rides in the drop and shows once that is nearly in place.
  const later = useAnimatedStyle(() => {
    const to = box.value;
    if (!bubble || !to) return { opacity: bubble ? 0 : 1 };
    const rest = 1 - open.value;
    return {
      opacity: interpolate(open.value, [0.7, 1], [0, 1], Extrapolation.CLAMP),
      transform: [
        { translateX: (origin.x + origin.width / 2 - to.x - to.width / 2) * rest },
        { translateY: (origin.y + origin.height / 2 - to.y - to.height / 2) * rest },
      ],
    };
  });
  return (
    <Modal visible transparent animationType="fade" onRequestClose={close} statusBarTranslucent>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.screen}
        >
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dim, dim]} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close"
            onPress={close}
            style={styles.outside}
          />
          <GestureDetector gesture={pull}>
            <Animated.View
              accessibilityViewIsModal
              onAccessibilityEscape={close}
              style={[
                styles.panel,
                corner && styles.corner,
                { paddingBottom: Math.max(insets.bottom, 10) },
                down,
              ]}
            >
              {/* Its own view: an entering animation would write over the pull. */}
              <Animated.View
                ref={panel}
                style={styles.rise}
                entering={
                  reduced || origin ? undefined : (corner ? grow : SlideInDown).duration(260)
                }
                onLayout={() => {
                  if (!bubble) return;
                  measure(() => {
                    if (opened.current) return;
                    opened.current = true;
                    open.value = withSpring(1, { damping: 24, stiffness: 260 });
                  });
                }}
              >
                <Surface radius={radius} back={drop} over={<View style={styles.fill} />}>
                  <Animated.View style={[styles.rise, later]}>
                    <GestureDetector gesture={list}>
                      <ScrollView
                        bounces={false}
                        scrollEventThrottle={16}
                        onScroll={({ nativeEvent }) => {
                          scrolled.value = nativeEvent.contentOffset.y;
                        }}
                        style={styles.list}
                        contentContainerStyle={styles.body}
                        keyboardShouldPersistTaps="handled"
                      >
                        <View style={styles.grip} />
                        {children}
                      </ScrollView>
                    </GestureDetector>
                  </Animated.View>
                </Surface>
              </Animated.View>
            </Animated.View>
          </GestureDetector>
        </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, justifyContent: 'flex-end' },
  dim: { backgroundColor: 'rgba(0, 0, 0, 0.5)' },
  outside: { flexGrow: 1, minHeight: 60 },
  panel: { paddingHorizontal: 10, maxHeight: '85%' },
  corner: { alignSelf: 'flex-start', width: '100%', maxWidth: 330 },
  rise: { flexShrink: 1 },
  list: { flexGrow: 0, borderRadius: 29 },
  // Lists over lists are hard to read through glass, so a sheet is nearly solid.
  fill: {
    position: 'absolute',
    top: 1,
    right: 1,
    bottom: 1,
    left: 1,
    borderRadius: 29,
    backgroundColor: 'rgba(30, 30, 30, 0.92)',
  },
  body: { padding: 16, paddingTop: 10, gap: 6 },
  grip: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    marginBottom: 6,
    backgroundColor: 'rgba(255, 255, 255, 0.3)',
  },
});
