import { useEffect } from 'react';
import {
  Dimensions,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  type KeyboardMetrics,
  type ViewProps,
} from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { keyboardRoom } from '../logic/keyboard';

const covered = (frame?: KeyboardMetrics | null) =>
  keyboardRoom(frame ?? undefined, Dimensions.get('window').height);

/**
 * Makes room for the keyboard at the bottom. The view of React Native that does this animates
 * the next layout of the whole app, which goes wrong when typing changes that layout meanwhile.
 */
function Room({ style, children, ...props }: ViewProps) {
  const room = useSharedValue(covered(Keyboard.metrics()));
  useEffect(() => {
    const move = (to: number, duration = 250) =>
      (room.value = withTiming(to, { duration, easing: Easing.out(Easing.cubic) }));
    const heard = [
      Keyboard.addListener('keyboardWillShow', ({ endCoordinates, duration }) =>
        move(covered(endCoordinates), duration),
      ),
      Keyboard.addListener('keyboardWillHide', ({ duration }) => move(0, duration)),
      // Neither of these is animated: they set right what the others may have missed.
      Keyboard.addListener('keyboardDidShow', ({ endCoordinates }) =>
        move(covered(endCoordinates), 80),
      ),
      Keyboard.addListener('keyboardDidHide', () => move(0, 80)),
    ];
    return () => heard.forEach((listener) => listener.remove());
  }, [room]);
  const padding = useAnimatedStyle(() => ({ paddingBottom: room.value }));
  return (
    <Animated.View {...props} style={[style, padding]}>
      {children}
    </Animated.View>
  );
}

export const KeyboardRoom =
  Platform.OS === 'ios'
    ? Room
    : (props: ViewProps) => <KeyboardAvoidingView behavior="height" {...props} />;
