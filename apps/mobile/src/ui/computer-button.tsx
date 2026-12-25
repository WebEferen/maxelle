import { StyleSheet, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { Round } from './controls';
import { Icon } from './icon';
import { useReducedMotion } from './reduced-motion';

/** Beside Settings: a computer with a tick or a cross, which opens where Maxelle works. */
export function ComputerButton({ on, onPress }: { on: boolean; onPress: () => void }) {
  const reduced = useReducedMotion();
  const name = on ? 'computerOn' : 'computerOff';
  return (
    <Round
      icon={name}
      label={`Your computer is ${on ? '' : 'not '}connected. See where Maxelle works`}
      onPress={onPress}
    >
      <View style={styles.icon}>
        <Animated.View
          key={name}
          entering={reduced ? undefined : FadeIn.duration(180)}
          exiting={reduced ? undefined : FadeOut.duration(180)}
          style={StyleSheet.absoluteFill}
        >
          <Icon name={name} />
        </Animated.View>
      </View>
    </Round>
  );
}

const styles = StyleSheet.create({ icon: { width: 20, height: 20 } });
