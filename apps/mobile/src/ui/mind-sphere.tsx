import {
  mindGroupNames,
  mindGroups,
  type MindGroup,
  type MindLink,
  type MindSnapshotNode,
} from '@maxelle/core';
import { GLView, type ExpoWebGLRenderingContext } from 'expo-gl';
import { useIsFocused } from 'expo-router';
import { Component, useEffect, useState, type ReactNode } from 'react';
import { AppState, StyleSheet, useWindowDimensions, View } from 'react-native';
import {
  GestureDetector,
  useCompetingGestures,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
} from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated';
import {
  createSphereRenderer,
  createSphereView,
  dragSphere,
  faceSphere,
  hitSphere,
  layoutSphere,
  placeLabels,
  sphereVertices,
  stepSphere,
  zoomSphere,
  type Size,
  type SphereRenderer,
} from '../../../desktop/ui/mind-sphere';
import { useReducedMotion } from './frame';
import { T } from './text';

interface Shown {
  nodes: readonly MindSnapshotNode[];
  links: readonly MindLink[];
  selected: string;
}
type Places = Partial<Record<MindGroup, { x: number; y: number; opacity: number }>>;

const gathering = 1.8;
const touch = 28;

/** The sphere's state outside React, so that a frame never renders a component. */
function createStage(place: (places: Places) => void) {
  const view = createSphereView();
  const boxes = new Map<MindGroup, Size>();
  let shown: Shown = { nodes: [], links: [], selected: '' };
  let layout = layoutSphere([]);
  let content = '';
  let surface: { gl: ExpoWebGLRenderingContext; renderer: SphereRenderer; size: Size } | undefined;
  let awake = false;
  let reduced = false;
  let dragging = false;
  let entered = false;
  let began = 0;
  let last = 0;
  let frame = 0;
  let moved = 0;
  let pinched = 1;

  const phase = () => (began ? Math.max(0, 1 - (performance.now() - began) / 1000 / gathering) : 0);

  function load() {
    surface?.renderer.load(
      sphereVertices(
        layout,
        { lifted: shown.selected, links: shown.links },
        phase() ? { view: { ...view }, size: surface.size } : undefined,
      ),
    );
  }

  function tick(now: number) {
    frame = 0;
    if (!surface || !awake) return void (last = 0);
    const seconds = last ? Math.min((now - last) / 1000, 0.05) : 0;
    last = now;
    const turning = !reduced && !shown.selected && !dragging && shown.nodes.length > 0;
    const moving = !dragging && stepSphere(view, seconds, turning);
    const gather = began > 0;
    if (gather && !phase()) began = 0;
    const { gl, renderer, size } = surface;
    const at = phase();
    renderer.draw(view, size, gl.drawingBufferWidth / size.width, at);
    gl.endFrameEXP();
    place(
      Object.fromEntries(
        placeLabels(layout, view, size, boxes).map(({ group, x, y, shown: fits, behind }) => [
          group,
          { x, y, opacity: fits && !at ? (behind ? 0.65 : 1) : 0 },
        ]),
      ),
    );
    if (moving || gather) frame = requestAnimationFrame(tick);
    else last = 0;
  }

  const wake = () => {
    if (!frame && awake && surface) frame = requestAnimationFrame(tick);
  };
  const stop = () => {
    cancelAnimationFrame(frame);
    frame = last = 0;
  };

  return {
    attach(gl: ExpoWebGLRenderingContext, size: Size): boolean {
      const renderer = createSphereRenderer(gl);
      if (!renderer) return false;
      surface = { gl, renderer, size };
      if (!entered && !reduced) began = performance.now();
      entered = true;
      load();
      wake();
      return true;
    },
    show(next: Shown) {
      const key = JSON.stringify([next.nodes.map((node) => [node.id, node.strength]), next.links]);
      const turned = next.selected !== shown.selected;
      const changed = key !== content;
      content = key;
      shown = next;
      if (changed) layout = layoutSphere(next.nodes);
      const node = layout.nodes.find((entry) => entry.id === next.selected);
      if (node && (turned || changed)) faceSphere(view, node.way, reduced);
      load();
      wake();
    },
    set(next: { awake: boolean; reduced: boolean }) {
      ({ awake, reduced } = next);
      if (reduced) began = view.spinX = view.spinY = 0;
      if (awake) wake();
      else stop();
    },
    box(group: MindGroup, size: Size) {
      boxes.set(group, size);
      wake();
    },
    hold() {
      view.spinX = view.spinY = 0;
      view.target = undefined;
      dragging = true;
      moved = performance.now();
    },
    drag(dx: number, dy: number) {
      const now = performance.now();
      dragSphere(view, dx, dy, (now - moved) / 1000);
      moved = now;
      wake();
    },
    release() {
      dragging = false;
      // A finger that rested before it lifted leaves no spin behind.
      if (reduced || performance.now() - moved > 80) view.spinX = view.spinY = 0;
      wake();
    },
    pinchStart() {
      pinched = view.zoom;
    },
    pinch(scale: number) {
      zoomSphere(view, pinched * scale);
      wake();
    },
    hit: (x: number, y: number) => surface && hitSphere(layout, view, surface.size, x, y, touch),
    stop,
  };
}

function Label({
  group,
  places,
  onSize,
}: {
  group: MindGroup;
  places: SharedValue<Places>;
  onSize: (size: Size) => void;
}) {
  const style = useAnimatedStyle(() => {
    const at = places.value[group];
    return {
      opacity: at?.opacity ?? 0,
      transform: [{ translateX: at?.x ?? 0 }, { translateY: at?.y ?? 0 }],
    };
  });
  return (
    <Animated.View
      pointerEvents="none"
      onLayout={({ nativeEvent }) => onSize(nativeEvent.layout)}
      style={[styles.label, style]}
    >
      <T maxFontSizeMultiplier={1.2} style={styles.name}>
        {mindGroupNames[group]}
      </T>
    </Animated.View>
  );
}

function Sphere({
  nodes,
  links,
  selected,
  seen,
  onSelect,
}: Shown & { seen: boolean; onSelect: (id: string) => void }) {
  const reduced = useReducedMotion();
  const focused = useIsFocused();
  const [active, setActive] = useState(AppState.currentState !== 'background');
  const [width, setWidth] = useState(0);
  const [failed, setFailed] = useState(false);
  const height = Math.round(Math.min(420, Math.max(260, useWindowDimensions().height * 0.45)));
  const places = useSharedValue<Places>({});
  const [stage] = useState(() => createStage((next) => (places.value = next)));

  useEffect(() => {
    const change = AppState.addEventListener('change', (next) => setActive(next === 'active'));
    return () => change?.remove();
  }, []);
  useEffect(
    () => stage.set({ awake: focused && active && seen, reduced }),
    [stage, focused, active, seen, reduced],
  );
  useEffect(() => stage.show({ nodes, links, selected }), [stage, nodes, links, selected]);
  useEffect(() => stage.stop, [stage]);

  const pan = usePanGesture({
    testID: 'sphere-turn',
    runOnJS: true,
    // Under the distance at which the page starts to scroll, so a drag from here turns.
    minDistance: 6,
    onBegin: () => stage.hold(),
    onUpdate: (event) => {
      if (event.numberOfPointers === 1) stage.drag(event.changeX, event.changeY);
    },
    onFinalize: () => stage.release(),
  });
  const pinch = usePinchGesture({
    runOnJS: true,
    onActivate: () => stage.pinchStart(),
    onUpdate: (event) => stage.pinch(event.scale),
  });
  const tap = useTapGesture({
    testID: 'sphere-tap',
    runOnJS: true,
    maxDistance: 10,
    onActivate: (event) => {
      const id = stage.hit(event.x, event.y);
      if (id) onSelect(id);
    },
  });
  const gestures = useCompetingGestures(useSimultaneousGestures(pan, pinch), tap);

  if (failed) return null;
  return (
    <View
      testID="mind-sphere"
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <GestureDetector gesture={gestures} touchAction="none" userSelect="none">
        <View
          collapsable={false}
          testID="mind-stage"
          onLayout={({ nativeEvent }) => setWidth(Math.round(nativeEvent.layout.width))}
          style={[styles.stage, { height }]}
        >
          {width ? (
            <GLView
              key={`${width}x${height}`}
              testID="mind-gl"
              msaaSamples={0}
              pointerEvents="none"
              style={StyleSheet.absoluteFill}
              onContextCreate={(gl) => {
                if (!stage.attach(gl, { width, height })) setFailed(true);
              }}
            />
          ) : null}
          {mindGroups
            .filter((group) => nodes.some((node) => node.group === group))
            .map((group) => (
              <Label
                key={group}
                group={group}
                places={places}
                onSize={(size) => stage.box(group, size)}
              />
            ))}
        </View>
      </GestureDetector>
      <T kind="small" numberOfLines={1} style={styles.caption}>
        {nodes.find((node) => node.id === selected)?.title ?? 'Drag to turn. Pinch to zoom.'}
      </T>
    </View>
  );
}

/** Where there is no GL at all, making the context throws. The list below says the same. */
class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

export const MindSphere = (props: Parameters<typeof Sphere>[0]) => (
  <Guard>
    <Sphere {...props} />
  </Guard>
);

const styles = StyleSheet.create({
  stage: { overflow: 'hidden' },
  label: {
    position: 'absolute',
    top: 0,
    left: 0,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: 'rgba(16, 16, 16, 0.8)',
    opacity: 0,
  },
  name: { fontSize: 12, lineHeight: 16 },
  caption: { textAlign: 'center' },
});
