import { BlurView } from 'expo-blur';
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from 'expo-glass-effect';
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, View, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';

const liquid = Platform.OS === 'ios' && isLiquidGlassAvailable() && isGlassEffectAPIAvailable();

function useReducedTransparency(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceTransparencyEnabled?.()?.then(setReduced);
    const change = AccessibilityInfo.addEventListener('reduceTransparencyChanged', setReduced);
    return () => change?.remove();
  }, []);
  return reduced;
}

// Keeps white and light grey text at 4.5:1 even with something white right behind the glass.
const scrim = 'rgba(12, 12, 12, 0.8)';

/** Light that falls on the upper edge of the glass and comes back faintly from below. */
function Shine({ shape }: { shape: ViewStyle }) {
  return (
    <LinearGradient
      colors={[
        'rgba(255, 255, 255, 0.07)',
        'rgba(255, 255, 255, 0.015)',
        'rgba(255, 255, 255, 0)',
        'rgba(255, 255, 255, 0.03)',
      ]}
      locations={[0, 0.3, 0.7, 1]}
      style={[StyleSheet.absoluteFill, shape]}
    />
  );
}

function Material({ radius, lit }: { radius: number; lit: boolean }) {
  const opaque = useReducedTransparency();
  const shape: ViewStyle = { borderRadius: radius, overflow: 'hidden' };
  if (opaque) return <View style={[StyleSheet.absoluteFill, shape, styles.solid]} />;
  if (liquid)
    return (
      <GlassView
        colorScheme="dark"
        glassEffectStyle="regular"
        style={[StyleSheet.absoluteFill, { borderRadius: radius }]}
      >
        <View style={[StyleSheet.absoluteFill, shape, styles.rim, { backgroundColor: scrim }]} />
        {lit ? <Shine shape={shape} /> : null}
      </GlassView>
    );
  // Android needs the whole screen wrapped to blur it, so there the glass is only see-through.
  if (Platform.OS === 'android')
    return (
      <>
        <LinearGradient
          colors={['rgba(34, 34, 34, 0.92)', 'rgba(18, 18, 18, 0.92)', 'rgba(27, 27, 27, 0.92)']}
          style={[StyleSheet.absoluteFill, shape, styles.rim]}
        />
        {lit ? <Shine shape={shape} /> : null}
      </>
    );
  return (
    <View style={[StyleSheet.absoluteFill, shape]}>
      <BlurView tint="dark" intensity={40} style={StyleSheet.absoluteFill} />
      <View style={[StyleSheet.absoluteFill, shape, styles.rim, { backgroundColor: scrim }]} />
      {lit ? <Shine shape={shape} /> : null}
    </View>
  );
}

/** A drop of clearer glass on top of the glass, lit from above. It fills its parent. */
export function Lens({ radius }: { radius: number }) {
  const opaque = useReducedTransparency();
  const shape: ViewStyle = { borderRadius: radius, overflow: 'hidden' };
  if (opaque) return <View style={[StyleSheet.absoluteFill, shape, styles.solidLens]} />;
  const shine = (
    <LinearGradient
      colors={[
        'rgba(255, 255, 255, 0.1)',
        'rgba(255, 255, 255, 0.03)',
        'rgba(255, 255, 255, 0.06)',
      ]}
      locations={[0, 0.55, 1]}
      style={[StyleSheet.absoluteFill, shape, styles.lens]}
    />
  );
  if (!liquid) return shine;
  return (
    <GlassView
      colorScheme="dark"
      glassEffectStyle="clear"
      style={[StyleSheet.absoluteFill, { borderRadius: radius }]}
    >
      {shine}
    </GlassView>
  );
}

/** The glass that floats over the content. It sits behind the children, so they may grow out of it. */
export function Surface({
  radius,
  style,
  over,
  back,
  lit = false,
  children,
}: {
  radius: number;
  style?: ViewStyle;
  /** Drawn on the edge of the glass, under the children. */
  over?: ReactNode;
  /** Moves the glass itself, for a panel that grows. */
  back?: ComponentProps<typeof Animated.View>['style'];
  /** A faint light on its upper edge. */
  lit?: boolean;
  children: ReactNode;
}) {
  return (
    <View>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, back]}>
        <Material radius={radius} lit={lit} />
        {over}
      </Animated.View>
      <View style={[styles.inner, style]}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  inner: { margin: 1 },
  solid: { backgroundColor: '#191919', borderWidth: 1, borderColor: '#565656' },
  solidLens: { backgroundColor: '#363636' },
  lens: { borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.14)' },
  rim: {
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.11)',
  },
});
