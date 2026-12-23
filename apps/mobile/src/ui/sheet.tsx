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
import Animated, { Keyframe, SlideInDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useReducedMotion } from './frame';
import { Surface } from './surface';

const grow = new Keyframe({
  0: { opacity: 0, transform: [{ translateX: -90 }, { translateY: 110 }, { scale: 0.4 }] },
  100: { opacity: 1, transform: [{ translateX: 0 }, { translateY: 0 }, { scale: 1 }] },
});

/** A glass panel from the bottom. A tap outside, Escape and the back gesture close it. */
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
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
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
        <Animated.View
          accessibilityViewIsModal
          onAccessibilityEscape={onClose}
          entering={reduced ? undefined : (corner ? grow : SlideInDown).duration(260)}
          style={[
            styles.panel,
            corner && styles.corner,
            { paddingBottom: Math.max(insets.bottom, 10) },
          ]}
        >
          <Surface radius={30}>
            <ScrollView
              // Lists over lists are hard to read through glass, so a sheet is nearly solid.
              style={styles.fill}
              contentContainerStyle={styles.body}
              keyboardShouldPersistTaps="handled"
            >
              <View style={styles.grip} />
              {children}
            </ScrollView>
          </Surface>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0, 0, 0, 0.5)' },
  outside: { flexGrow: 1, minHeight: 60 },
  panel: { paddingHorizontal: 10, maxHeight: '85%' },
  corner: { alignSelf: 'flex-start', width: '100%', maxWidth: 330 },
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
