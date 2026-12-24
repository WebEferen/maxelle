import { latestMind, nextOverlap, updateTask, openQuestions, waitingCards } from '@maxelle/core';
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { useCloud, useServices, useWorkspace } from '../../services/context';
import { comingUp, dayKey, dayLabel, clockTime } from '../../logic/views';
import { Button, Card, Empty, Line, Round } from '../../ui/controls';
import { Icon } from '../../ui/icon';
import { Screen } from '../../ui/screen';
import { Action } from '../../ui/sync-panel';
import { T } from '../../ui/text';
import { useNow } from '../../ui/use-now';

export default function Activity() {
  const workspace = useWorkspace();
  const { store } = useServices();
  const cloud = useCloud();
  const router = useRouter();
  const now = useNow();
  const overlap = nextOverlap(workspace, now);
  const coming = comingUp(workspace, now);
  const routines =
    latestMind(workspace)
      ?.nodes.filter((node) => node.group === 'habits')
      .slice(0, 3) ?? [];
  const waiting = waitingCards(workspace).length + openQuestions(workspace).length;
  const forYou =
    waiting > 0 || overlap !== undefined || cloud.error !== '' || cloud.state === 'code';

  return (
    <Screen tabbed title="Activity">
      {!forYou && !coming.length ? (
        <Empty
          art="calm"
          title="All quiet"
          text="Reminders and things that need your word show up here."
        />
      ) : null}
      {forYou ? (
        <T kind="label" accessibilityRole="header">
          For you
        </T>
      ) : null}
      {waiting ? (
        <Card>
          <T kind="heading">
            {waiting === 1 ? 'One card waits for you' : `${waiting} cards wait for you`}
          </T>
          <Button label="See them" kind="secondary" onPress={() => router.push('/waiting')} />
        </Card>
      ) : null}
      {overlap ? (
        <Card>
          <T kind="heading">Two things at {overlap.event.start}</T>
          <T kind="note">
            {dayLabel(overlap.event.date, now)}: {overlap.other.title} and {overlap.event.title}.
          </T>
          <Button label="See the way out" kind="secondary" onPress={() => router.push('/clash')} />
        </Card>
      ) : null}
      {cloud.state === 'code' || cloud.error ? (
        <Card>
          <T kind="heading">{cloud.state === 'code' ? 'Syncing needs your code' : 'Syncing'}</T>
          <T kind="note">{cloud.error || 'Enter the code from your computer to see your data.'}</T>
          <Button label="Open Settings" kind="secondary" onPress={() => router.push('/settings')} />
        </Card>
      ) : null}
      {coming.length ? (
        <View>
          <T kind="label" accessibilityRole="header">
            Coming up
          </T>
          {coming.map((item, index) => {
            const at = new Date(item.at);
            return (
              <View key={item.id}>
                {index ? <Line /> : null}
                <View style={styles.row}>
                  <Icon name="bell" size={21} />
                  <Pressable
                    accessibilityRole="button"
                    onPress={() =>
                      router.push({
                        pathname: '/add',
                        params: { kind: item.kind, id: item.recordId },
                      })
                    }
                    style={{ flex: 1, minHeight: 44, justifyContent: 'center' }}
                  >
                    <T kind="item">{item.title}</T>
                    <T kind="small">
                      {dayLabel(dayKey(at), now)}, {clockTime(at)}
                    </T>
                  </Pressable>
                  {item.kind === 'task' ? (
                    <Round
                      icon="check"
                      label={'Mark done: ' + item.title}
                      onPress={() =>
                        void store.update((next) => updateTask(next, item.recordId, { done: true }))
                      }
                    />
                  ) : null}
                </View>
              </View>
            );
          })}
        </View>
      ) : null}
      {routines.length ? (
        <View>
          <T kind="label" accessibilityRole="header">
            Routines
          </T>
          {routines.map((node, index) => (
            <View key={node.id}>
              {index ? <Line /> : null}
              <Pressable
                accessibilityRole="button"
                onPress={() => router.push({ pathname: '/mind', params: { node: node.id } })}
                style={({ pressed }) => [styles.routine, pressed && { opacity: 0.7 }]}
              >
                <T kind="item">{node.title}</T>
                <T kind="small">{node.use}</T>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
      <Action
        icon="learn"
        title="What Maxelle knows"
        hint="See it as a map"
        onPress={() => router.push('/mind')}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
  routine: { minHeight: 48, justifyContent: 'center', paddingVertical: 8 },
});
