import { useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedProps, useSharedValue, withTiming } from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';
import type { FirstStep } from '../logic/onboarding';
import { Button } from './controls';
import { useReducedMotion } from './frame';
import { HomeRow } from './home-row';
import { Icon } from './icon';
import { fromPress, type Origin } from './origin';
import { Sheet, useSheet } from './sheet';
import { T } from './text';
import { colors, target } from './theme';

const places = {
  key: '/settings',
  message: { pathname: '/chat/[id]', params: { id: 'new' } },
  plan: '/add',
  sync: '/settings',
} as const;

const Arc = Animated.createAnimatedComponent(Circle);
const around = 2 * Math.PI * 12;

function Ring({ part }: { part: number }) {
  const reduced = useReducedMotion();
  const filled = useSharedValue(part);
  useEffect(() => {
    filled.value = reduced ? part : withTiming(part, { duration: 500 });
  }, [part, reduced]);
  const arc = useAnimatedProps(() => ({ strokeDashoffset: around * (1 - filled.value) }));
  return (
    <Svg width={30} height={30} viewBox="0 0 30 30">
      <Circle cx={15} cy={15} r={12} fill="none" stroke="rgba(255,255,255,0.2)" strokeWidth={3} />
      <Arc
        cx={15}
        cy={15}
        r={12}
        fill="none"
        stroke={colors.ink}
        strokeWidth={3}
        strokeLinecap="round"
        strokeDasharray={around}
        rotation={-90}
        origin="15, 15"
        animatedProps={arc}
      />
    </Svg>
  );
}

/** The next thing to try, as one line. The whole list opens from it. */
export function FirstSteps({ steps, onHide }: { steps: FirstStep[]; onHide: () => void }) {
  const router = useRouter();
  const row = useRef<ComponentRef<typeof View>>(null);
  const [open, setOpen] = useState<{ origin?: Origin | undefined }>();
  const done = steps.filter((step) => step.done).length;
  const next = steps.find((step) => !step.done);
  const count = `${done} of ${steps.length} done`;

  useEffect(() => {
    if (next) return;
    setOpen(undefined);
    const timer = setTimeout(onHide, 2500);
    return () => clearTimeout(timer);
  }, [!next]);

  const close = () => {
    setOpen(undefined);
    if (row.current) AccessibilityInfo.sendAccessibilityEvent?.(row.current, 'focus');
  };

  const { ref: sheet } = useSheet(close);

  return (
    <>
      <HomeRow
        ref={row}
        leading={<Ring part={done / steps.length} />}
        title={next?.title ?? 'All set'}
        note={count}
        label={next ? `${next.title}. First steps, ${count}` : `All set. First steps, ${count}`}
        onPress={next ? (event) => fromPress(event, (origin) => setOpen({ origin })) : undefined}
      />
      {open ? (
        <Sheet ref={sheet} origin={open.origin} onClose={close}>
          <T kind="heading" accessibilityRole="header">
            First steps
          </T>
          {steps.map((step) => {
            const inside = (
              <>
                <View style={[styles.mark, step.done && styles.done]}>
                  {step.done ? <Icon name="check" size={14} color={colors.inverse} /> : null}
                </View>
                <T kind="item" style={[{ flex: 1 }, step.done && { color: colors.muted }]}>
                  {step.title}
                </T>
                {step.done ? null : <Icon name="right" size={16} color={colors.inkSoft} />}
              </>
            );
            return step.done ? (
              <View
                key={step.id}
                accessible
                accessibilityLabel={`${step.title}, done`}
                style={styles.row}
              >
                {inside}
              </View>
            ) : (
              <Pressable
                key={step.id}
                accessibilityRole="button"
                accessibilityLabel={step.title}
                onPress={() => {
                  setOpen(undefined);
                  router.push(places[step.id]);
                }}
                style={styles.row}
              >
                {inside}
              </Pressable>
            );
          })}
          <Button label="Hide first steps" kind="ghost" onPress={onHide} />
        </Sheet>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: target + 4 },
  mark: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: '#9a9a9a',
    alignItems: 'center',
    justifyContent: 'center',
  },
  done: { backgroundColor: colors.solid, borderColor: colors.solid },
});
