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
const scrim = 'rgba(34, 34, 34, 0.76)';
// For a bar of icons, which needs 3:1. The glass itself is dark already.
const thinScrim = 'rgba(24, 24, 24, 0.4)';

/** Light that falls on the upper edge of clear glass and comes back faintly from below. */
function Shine({ shape }: { shape: ViewStyle }) {
  return (
    <LinearGradient
      colors={[
        'rgba(255, 255, 255, 0.2)',
        'rgba(255, 255, 255, 0.05)',
        'rgba(255, 255, 255, 0)',
        'rgba(255, 255, 255, 0.08)',
      ]}
      locations={[0, 0.3, 0.7, 1]}
      style={[StyleSheet.absoluteFill, shape, styles.brightRim]}
    />
  );
}

function Material({ radius, clear }: { radius: number; clear: boolean }) {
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
        <View
          style={[
            StyleSheet.absoluteFill,
            shape,
            clear ? null : styles.rim,
            { backgroundColor: clear ? thinScrim : scrim },
          ]}
        />
        {clear ? <Shine shape={shape} /> : null}
      </GlassView>
    );
  // Android needs the whole screen wrapped to blur it, so there the glass is only see-through.
  if (Platform.OS === 'android')
    return (
      <>
        <LinearGradient
          colors={['rgba(62, 62, 62, 0.9)', 'rgba(36, 36, 36, 0.9)', 'rgba(52, 52, 52, 0.9)']}
          style={[StyleSheet.absoluteFill, shape, styles.rim]}
        />
        {clear ? <Shine shape={shape} /> : null}
      </>
    );
  return (
    <View style={[StyleSheet.absoluteFill, shape]}>
      <BlurView tint="dark" intensity={clear ? 70 : 40} style={StyleSheet.absoluteFill} />
      <View
        style={[
          StyleSheet.absoluteFill,
          shape,
          clear ? null : styles.rim,
          { backgroundColor: clear ? thinScrim : scrim },
        ]}
      />
      {clear ? <Shine shape={shape} /> : null}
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
        'rgba(255, 255, 255, 0.24)',
        'rgba(255, 255, 255, 0.07)',
        'rgba(255, 255, 255, 0.13)',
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
  clear = false,
  children,
}: {
  radius: number;
  style?: ViewStyle;
  /** Drawn on the edge of the glass, under the children. */
  over?: ReactNode;
  /** Moves the glass itself, for a panel that grows. */
  back?: ComponentProps<typeof Animated.View>['style'];
  /** Lets more of what is behind through. Only for icons, not for words to read. */
  clear?: boolean;
  children: ReactNode;
}) {
  return (
    <View>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, back]}>
        <Material radius={radius} clear={clear} />
        {over}
      </Animated.View>
      <View style={[styles.inner, style]}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  inner: { margin: 1 },
  solid: { backgroundColor: '#242424', borderWidth: 1, borderColor: '#565656' },
  solidLens: { backgroundColor: '#454545' },
  lens: { borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.2)' },
  brightRim: { borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.24)' },
  rim: {
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
});
