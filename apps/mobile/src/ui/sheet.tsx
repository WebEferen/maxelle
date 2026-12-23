import type { ReactNode } from 'react';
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
import { Surface } from './surface';

const grow = new Keyframe({
  0: { opacity: 0, transform: [{ translateX: -90 }, { translateY: 110 }, { scale: 0.4 }] },
  100: { opacity: 1, transform: [{ translateX: 0 }, { translateY: 0 }, { scale: 1 }] },
});

/** Pulled this far down, or let go this fast, a sheet closes. */
const far = 90;
const fast = 700;

/** A glass panel from the bottom. A pull down, a tap outside, Escape and the back gesture close it. */
export function Sheet({
  onClose,
  children,
  corner = false,
}: {
  onClose: () => void;
  children: ReactNode;
  /** A narrow menu that grows from the lower left. */
  corner?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const pulled = useSharedValue(0);
  const scrolled = useSharedValue(0);
  const from = useSharedValue(0);
  const list = useNativeGesture({});
  const pull = usePanGesture({
    testID: 'sheet-pull',
    activeOffsetY: 10,
    failOffsetX: [-24, 24],
    // The list keeps scrolling. The sheet moves only when the list is at its top.
    simultaneousWith: list,
    onActivate: () => {
      from.value = scrolled.value;
    },
    onUpdate: (event) => {
      pulled.value = from.value > 0 ? 0 : Math.max(0, event.translationY);
    },
    onDeactivate: (event) => {
      if (from.value > 0) return;
      if (event.translationY > far || event.velocityY > fast) {
        if (!reduced) pulled.value = withTiming(700, { duration: 200 });
        scheduleOnRN(onClose);
      } else pulled.value = reduced ? 0 : withSpring(0, { damping: 20, stiffness: 240 });
    },
  });
  const down = useAnimatedStyle(() => ({ transform: [{ translateY: pulled.value }] }));
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.screen}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close"
            onPress={onClose}
            style={styles.outside}
          />
          <GestureDetector gesture={pull}>
            <Animated.View
              accessibilityViewIsModal
              onAccessibilityEscape={onClose}
              style={[
                styles.panel,
                corner && styles.corner,
                { paddingBottom: Math.max(insets.bottom, 10) },
                down,
              ]}
            >
              {/* Its own view: an entering animation would write over the pull. */}
              <Animated.View
                style={styles.rise}
                entering={reduced ? undefined : (corner ? grow : SlideInDown).duration(260)}
              >
                <Surface radius={30}>
                  <GestureDetector gesture={list}>
                    <ScrollView
                      bounces={false}
                      scrollEventThrottle={16}
                      onScroll={({ nativeEvent }) => {
                        scrolled.value = nativeEvent.contentOffset.y;
                      }}
                      // Lists over lists are hard to read through glass, so a sheet is nearly solid.
                      style={styles.fill}
                      contentContainerStyle={styles.body}
                      keyboardShouldPersistTaps="handled"
                    >
                      <View style={styles.grip} />
                      {children}
                    </ScrollView>
                  </GestureDetector>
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
  screen: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0, 0, 0, 0.5)' },
  outside: { flexGrow: 1, minHeight: 60 },
  panel: { paddingHorizontal: 10, maxHeight: '85%' },
  corner: { alignSelf: 'flex-start', width: '100%', maxWidth: 330 },
  rise: { flexShrink: 1 },
  fill: { flexGrow: 0, borderRadius: 29, backgroundColor: 'rgba(30, 30, 30, 0.92)' },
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
