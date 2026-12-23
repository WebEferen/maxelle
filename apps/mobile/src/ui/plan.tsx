import { LinearGradient } from 'expo-linear-gradient';
import { StyleSheet, View } from 'react-native';
import { planNames, premium, type Plan } from '../../../../packages/sync/plan';
import { useCloud } from '../services/context';
import { Button } from './controls';
import { Icon } from './icon';
import type { Origin } from './origin';
import { Sheet, useSheet } from './sheet';
import { T } from './text';
import { colors } from './theme';

/** The one place that knows where the plan of the account comes from. */
export const usePlan = (): Plan => useCloud().plan;

const ink = '#141414';

/** A breath of the plan's colour for glass. Nothing on Basic. */
export const planTint: Partial<Record<Plan, string>> = {
  premium: '255, 178, 138',
  ultimate: '178, 176, 255',
};

/** Premium is the one coloured thing in the app. Basic stays grey. */
export function PlanBadge({ plan }: { plan: Plan }) {
  const label = (
    <T kind="label" style={[styles.name, plan !== 'basic' && { color: ink }]}>
      {planNames[plan]}
    </T>
  );
  if (plan === 'basic') return <View style={[styles.badge, styles.basic]}>{label}</View>;
  return (
    <LinearGradient
      colors={plan === 'ultimate' ? ['#CFC2FF', '#9DB8FF'] : ['#FFD39A', '#FF9E80']}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 0 }}
      style={styles.badge}
    >
      <Icon name="activity" size={13} color={ink} />
      {label}
    </LinearGradient>
  );
}

/** What Premium is. Nothing is sold here, and nothing leads to a place that sells it. */
export function PremiumSheet({
  onClose,
  origin,
}: {
  onClose: () => void;
  origin?: Origin | undefined;
}) {
  const { ref, close } = useSheet(onClose);
  return (
    <Sheet ref={ref} origin={origin} onClose={onClose}>
      <PlanBadge plan="premium" />
      <T kind="heading" accessibilityRole="header">
        {premium.title}
      </T>
      <T kind="note">{premium.lead}</T>
      {premium.points.map((point) => (
        <View key={point} style={styles.point}>
          <Icon name="check" size={16} />
          <T style={{ flex: 1 }}>{point}</T>
        </View>
      ))}
      <T kind="label">{premium.price}</T>
      <T kind="small">{premium.soon}</T>
      <Button label="Got it" onPress={close} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 11,
  },
  basic: { backgroundColor: colors.soft, borderWidth: 1, borderColor: colors.line },
  name: { fontSize: 12, lineHeight: 16 },
  point: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 3 },
});
