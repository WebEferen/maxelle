import { enableAutomation, nextRun, type Automation } from '@maxelle/core';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Switch, View } from 'react-native';
import { useCloud, useServices, useWorkspace } from '../services/context';
import { clockTime, dayKey, dayLabel, daysText } from '../logic/views';
import { Button, Card, Empty, Line, Notice, Round, Row } from '../ui/controls';
import { fromPress, type Origin } from '../ui/origin';
import { PlanBadge, PremiumSheet, usePlan } from '../ui/plan';
import { Face } from '../ui/portrait';
import { Screen } from '../ui/screen';
import { T } from '../ui/text';
import { colors } from '../ui/theme';
import { useNow } from '../ui/use-now';
import { useRun } from '../ui/use-run';

export default function Automations() {
  const workspace = useWorkspace();
  const { store } = useServices();
  const synced = useCloud().state === 'on';
  const router = useRouter();
  const now = useNow();
  const { error, run } = useRun();
  const plan = usePlan();
  const [offer, setOffer] = useState<{ origin?: Origin | undefined }>();
  const items = workspace.automations ?? [];
  const add = () => router.push('/automation');

  const about = (item: Automation) => {
    const next = nextRun(item, now);
    const agent = workspace.agents.find((entry) => entry.id === item.agentId)?.name;
    return [
      [
        item.flow ? 'Blocks' : agent,
        item.days.length ? `${daysText(item.days)} at ${item.time}` : 'Only when you run it',
      ],
      [
        next
          ? `Next ${dayLabel(dayKey(next), now).toLowerCase()}, ${clockTime(next)}`
          : item.days.length
            ? 'Off'
            : '',
        item.runsOn ? 'on ' + item.runsOn.name : 'waiting for your computer',
      ],
    ].map((line) => line.filter(Boolean).join(' · '));
  };

  return (
    <Screen
      back
      title="Automations"
      right={<Round icon="plus" label="New automation" solid onPress={add} />}
    >
      {synced ? null : (
        <Card>
          <Row
            title="Your computer runs them"
            hint="Turn on syncing, so what you set here reaches it."
          />
          <Button label="Open Settings" kind="secondary" onPress={() => router.push('/settings')} />
        </Card>
      )}
      <Notice text={error} />
      {items.length ? (
        <>
          <View>
            {items.map((item, index) => {
              const [first, second] = about(item);
              return (
                <View key={item.id}>
                  {index ? <Line /> : null}
                  <View style={styles.row}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${item.title}, ${first}, ${second}`}
                      accessibilityHint="Opens it for changes"
                      onPress={() =>
                        router.push({ pathname: '/automation', params: { id: item.id } })
                      }
                      style={({ pressed }) => [styles.open, pressed && { opacity: 0.7 }]}
                    >
                      <Face
                        agent={workspace.agents.find((entry) => entry.id === item.agentId)}
                        size={40}
                      />
                      <View style={{ flex: 1 }}>
                        <T kind="item">{item.title}</T>
                        <T kind="small">{first}</T>
                        <T kind="small">{second}</T>
                      </View>
                    </Pressable>
                    <Switch
                      accessibilityLabel={item.title}
                      value={item.enabled}
                      onValueChange={(on) =>
                        void run(() =>
                          store.update((current) => enableAutomation(current, item.id, on)),
                        )
                      }
                      trackColor={{ false: '#3a3a3a', true: '#8c8c8c' }}
                      thumbColor={colors.solid}
                      ios_backgroundColor="#3a3a3a"
                    />
                  </View>
                </View>
              );
            })}
          </View>
          <T kind="small">
            They run on your computer while Maxelle is open there. The result waits for you in a
            conversation.
          </T>
        </>
      ) : (
        <Empty
          art="schedule"
          title="Nothing on a schedule"
          text="Give an agent something to do at a set time. Your computer does it and the result waits in a conversation."
        >
          <Button label="New automation" onPress={add} />
        </Empty>
      )}
      {plan === 'basic' ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Run them with your computer off, Premium"
          onPress={(event) => fromPress(event, (origin) => setOffer({ origin }))}
          style={({ pressed }) => [styles.offer, pressed && { opacity: 0.7 }]}
        >
          <T kind="note" style={{ flex: 1 }}>
            Run them with your computer off
          </T>
          <View>
            <PlanBadge plan="premium" />
          </View>
        </Pressable>
      ) : null}
      {offer ? <PremiumSheet origin={offer.origin} onClose={() => setOffer(undefined)} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  offer: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 },
  open: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 64,
    paddingVertical: 12,
  },
});
