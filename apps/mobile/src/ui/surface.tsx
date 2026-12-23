import { BlurView } from 'expo-blur';
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from 'expo-glass-effect';
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, View, type ViewStyle } from 'react-native';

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

function Material({ radius }: { radius: number }) {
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
      </GlassView>
    );
  // Android needs the whole screen wrapped to blur it, so there the glass is only see-through.
  if (Platform.OS === 'android')
    return (
      <LinearGradient
        colors={['rgba(62, 62, 62, 0.9)', 'rgba(36, 36, 36, 0.9)', 'rgba(52, 52, 52, 0.9)']}
        style={[StyleSheet.absoluteFill, shape, styles.rim]}
      />
    );
  return (
    <View style={[StyleSheet.absoluteFill, shape]}>
      <BlurView tint="dark" intensity={40} style={StyleSheet.absoluteFill} />
      <View style={[StyleSheet.absoluteFill, shape, styles.rim, { backgroundColor: scrim }]} />
    </View>
  );
}

/** The glass that floats over the content. It sits behind the children, so they may grow out of it. */
export function Surface({
  radius,
  style,
  children,
}: {
  radius: number;
  style?: ViewStyle;
  children: ReactNode;
}) {
  return (
    <View>
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Material radius={radius} />
      </View>
      <View style={[styles.inner, style]}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  inner: { margin: 1 },
  solid: { backgroundColor: '#242424', borderWidth: 1, borderColor: '#565656' },
  rim: {
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.24)',
    borderTopColor: 'rgba(255, 255, 255, 0.52)',
  },
});
