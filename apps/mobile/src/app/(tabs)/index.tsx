import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { useCloud, usePhone, useWorkspace } from '../../services/context';
import { dayLabel, headline, nextUp } from '../../logic/views';
import { Composer } from '../../ui/composer';
import { Button, Card, Line, Notice, Round } from '../../ui/controls';
import { Icon } from '../../ui/icon';
import { Portrait } from '../../ui/portrait';
import { Screen } from '../../ui/screen';
import { T } from '../../ui/text';
import { colors } from '../../ui/theme';
import { useNow } from '../../ui/use-now';
import { useSay } from '../../ui/use-say';

export default function Home() {
  const workspace = useWorkspace();
  const cloud = useCloud();
  const { keys } = usePhone();
  const router = useRouter();
  const say = useSay();
  const now = useNow();
  const [first, second] = headline(workspace, now);
  const next = nextUp(workspace, now).slice(0, 3);
  const sync = cloud.state !== 'on' ? 'Not syncing' : cloud.error ? 'Sync problem' : 'Synced';

  return (
    <Screen
      tabbed
      footer={<Composer placeholder="Message Maxelle" onSend={(text) => say('', text)} />}
    >
      <View style={styles.top}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${sync}. Open settings`}
          onPress={() => router.push('/settings')}
          style={styles.chip}
        >
          {sync === 'Synced' ? <Icon name="check" size={16} color={colors.inkSoft} /> : null}
          <T kind="small" style={{ color: colors.inkSoft }}>
            {sync}
          </T>
        </Pressable>
        <Round icon="settings" label="Settings" onPress={() => router.push('/settings')} />
      </View>
      <T kind="hero" style={{ textAlign: 'center' }}>
        {first + '\n' + second}
      </T>
      <View style={styles.art}>
        <Portrait agent={{ id: 'maxelle', name: 'Maxelle' }} size={next.length ? 290 : 330} />
      </View>
      {keys.length ? null : (
        <Card>
          <T kind="heading">Add your model key</T>
          <T kind="note">
            This phone answers with your own OpenAI or Anthropic key. Tasks and your calendar work
            without it.
          </T>
          <Button label="Add a key" onPress={() => router.push('/settings')} />
        </Card>
      )}
      {next.length ? (
        <Card>
          <T kind="label" accessibilityRole="header">
            Next up
          </T>
          {next.map((item, index) => (
            <View key={item.kind + item.id}>
              {index ? <Line /> : null}
              <Pressable
                accessibilityRole="button"
                onPress={() =>
                  router.push({ pathname: '/add', params: { kind: item.kind, id: item.id } })
                }
                style={styles.next}
              >
                <Icon name={item.kind === 'task' ? 'tasks' : 'calendar'} />
                <View style={{ flex: 1 }}>
                  <T kind="item">{item.title}</T>
                  <T kind="small">
                    {dayLabel(item.date, now)}
                    {item.time ? ', ' + item.time : ''}
                  </T>
                </View>
              </Pressable>
            </View>
          ))}
        </Card>
      ) : null}
      <Notice text={cloud.error} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.edge,
    backgroundColor: colors.raised,
  },
  // The portrait's own empty margin may run under its neighbours.
  art: {
    alignItems: 'center',
    flexGrow: 1,
    justifyContent: 'center',
    marginVertical: -24,
    zIndex: -1,
  },
  next: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 },
});
