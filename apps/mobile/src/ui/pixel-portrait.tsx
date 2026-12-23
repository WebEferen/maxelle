import { GLView, type ExpoWebGLRenderingContext } from 'expo-gl';
import { useIsFocused } from 'expo-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { phaseAt } from '../../../desktop/ui/home-art';
import { useReducedMotion } from './reduced-motion';
import { pixelArt } from './pixel-art';
import { Portrait } from './portrait';

/** Maxelle, coming apart into a grid of pixels and gathering again, as on the desktop. */
export function PixelPortrait({ size }: { size: number }) {
  return <Pixels size={size} focused={useIsFocused()} phaseOf={phaseAt} />;
}

/** `waiting` stands there until the pixels can be drawn. */
export function Pixels({
  size,
  focused = true,
  phaseOf,
  onLive,
  waiting = <Portrait agent={{ id: 'maxelle', name: 'Maxelle' }} size={size} />,
}: {
  size: number;
  focused?: boolean;
  phaseOf: (seconds: number) => number;
  onLive?: () => void;
  waiting?: ReactNode;
}) {
  const reduced = useReducedMotion();
  const [active, setActive] = useState(AppState.currentState !== 'background');
  const [width, setWidth] = useState(0);
  const [art, setArt] = useState<{
    gl: ExpoWebGLRenderingContext;
    draw: (phase: number) => void;
    size: string;
  }>();
  // Time that has passed while it was moving, so a pause does not make it jump.
  const elapsed = useRef(0);
  const shape = `${width}x${size}`;
  const live = !reduced && art?.size === shape;

  useEffect(() => {
    const change = AppState.addEventListener('change', (next) => setActive(next === 'active'));
    return () => change?.remove();
  }, []);

  useEffect(() => {
    if (!live || !art || !focused || !active) return;
    let frame = 0;
    let before: number | undefined;
    const step = (now: number) => {
      elapsed.current += before === undefined ? 0 : (now - before) / 1000;
      before = now;
      art.draw(phaseOf(elapsed.current));
      art.gl.endFrameEXP();
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [live, art, focused, active, phaseOf]);

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={({ nativeEvent }) => setWidth(Math.round(nativeEvent.layout.width))}
      style={{ alignSelf: 'stretch', height: size, alignItems: 'center' }}
    >
      {live ? null : waiting}
      {!reduced && width ? (
        <GLView
          key={shape}
          msaaSamples={0}
          pointerEvents="none"
          style={StyleSheet.absoluteFill}
          onContextCreate={(gl) => {
            const draw = pixelArt(gl, width, size);
            if (!draw) return;
            setArt({ gl, draw, size: shape });
            onLive?.();
          }}
        />
      ) : null}
    </View>
  );
}
