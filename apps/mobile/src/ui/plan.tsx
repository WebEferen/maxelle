import { LinearGradient } from 'expo-linear-gradient';
import { StyleSheet, View } from 'react-native';
import { planNames, planOf, premium, type Plan } from '../../../../packages/sync/plan';
import { useCloud } from '../services/context';
import { Button } from './controls';
import { Icon } from './icon';
import { Sheet } from './sheet';
import { T } from './text';
import { colors } from './theme';

/** The one place that knows where the plan of the account comes from. */
export const usePlan = (): Plan => planOf((useCloud() as { plan?: unknown }).plan);

const ink = '#141414';

/** Premium is the one coloured thing in the app. Basic stays grey. */
export function PlanBadge({ plan }: { plan: Plan }) {
  const label = (
    <T kind="label" style={[styles.name, plan === 'premium' && { color: ink }]}>
      {planNames[plan]}
    </T>
  );
  if (plan === 'basic') return <View style={[styles.badge, styles.basic]}>{label}</View>;
  return (
    <LinearGradient
      colors={['#FFD39A', '#FF9E80']}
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
export function PremiumSheet({ onClose }: { onClose: () => void }) {
  return (
    <Sheet onClose={onClose}>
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
      <Button label="Got it" onPress={onClose} />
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
