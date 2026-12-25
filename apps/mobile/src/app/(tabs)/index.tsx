import { openQuestions, outsideEvents, waitingCards } from '@maxelle/core';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import {
  useCloud,
  useComputers,
  usePhone,
  useServices,
  useWorkspace,
} from '../../services/context';
import { firstSteps } from '../../logic/onboarding';
import { dayLabel, headline, nextUp } from '../../logic/views';
import { Composer } from '../../ui/composer';
import { ComputerButton } from '../../ui/computer-button';
import { ComputersSheet } from '../../ui/computers-sheet';
import { Notice, Round } from '../../ui/controls';
import { OutsideSheet } from '../../ui/outside-sheet';
import { FirstSteps } from '../../ui/first-steps';
import { GoThere } from '../../ui/go-there';
import { useKeyboardOpen } from '../../ui/floating';
import { HomeRow } from '../../ui/home-row';
import { Icon } from '../../ui/icon';
import { PixelPortrait } from '../../ui/pixel-portrait';
import { Screen } from '../../ui/screen';
import { T } from '../../ui/text';
import { colors } from '../../ui/theme';
import { useNow } from '../../ui/use-now';
import { useSay } from '../../ui/use-say';

export default function Home() {
  const workspace = useWorkspace();
  const cloud = useCloud();
  const { keys, works, stepsDismissed } = usePhone();
  const services = useServices();
  const router = useRouter();
  // Set by the "Ask Maxelle" widget.
  const { do: wanted, code } = useLocalSearchParams<{ do?: string; code?: string }>();
  const navigation = useNavigation<{
    setParams(params: { do: undefined; code: undefined }): void;
  }>();
  const [start, setStart] = useState<'write' | 'dictate' | 'photo'>();
  useEffect(() => {
    if (wanted !== 'write' && wanted !== 'dictate' && wanted !== 'photo') return;
    // Anyone can make this link. Without the widget's code it only puts the cursor in the message.
    void services.glance.allows(code).then(
      (ours) => setStart(ours ? wanted : 'write'),
      () => setStart('write'),
    );
  }, [services, wanted, code]);
  const say = useSay();
  const now = useNow();
  const keyboard = useKeyboardOpen();
  const short = useWindowDimensions().height < 620;
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const [first, second] = headline(workspace, now);
  const next = nextUp(workspace, now);
  const waiting = waitingCards(workspace).length + openQuestions(workspace).length;
  const [soon] = next;
  const [shown, setShown] = useState('');
  const outside = shown ? outsideEvents(workspace).find(({ id }) => id === shown) : undefined;
  const sync = cloud.state !== 'on' ? 'Not syncing' : cloud.error ? 'Sync problem' : '';
  const computers = useComputers().all;
  const [where, setWhere] = useState(false);
  const steps = firstSteps(workspace, {
    keys,
    syncing: cloud.state === 'on',
    syncAvailable: services.syncAvailable,
    works,
  });
  const starting = !stepsDismissed;
  // The portrait has an empty margin of its own, so it may be a little taller than its space.
  const size = Math.round(Math.max(120, Math.min(room.height * 1.2, room.width, 340)));

  return (
    <Screen
      tabbed
      dense
      footer={
        <View style={{ gap: 12 }}>
          {keyboard || !soon || (short && starting) ? null : (
            <HomeRow
              leading={<Icon name={soon.kind === 'task' ? 'tasks' : 'calendar'} />}
              title={soon.title}
              note={
                dayLabel(soon.date, now) +
                (soon.time ? ', ' + soon.time : '') +
                (next.length > 1 ? ` and ${next.length - 1} more` : '')
              }
              label={
                next.length > 1
                  ? `Next up: ${soon.title}, and ${next.length - 1} more. Open the plan`
                  : `Next up: ${soon.title}`
              }
              onPress={() => {
                if (next.length > 1) router.navigate('/plan');
                else if (soon.kind === 'outside') setShown(soon.id);
                else router.push({ pathname: '/add', params: { kind: soon.kind, id: soon.id } });
              }}
            />
          )}
          {keyboard || !soon || soon.kind === 'outside' ? null : (
            <GoThere kind={soon.kind} id={soon.id} />
          )}
          {keyboard || !starting ? null : (
            <FirstSteps steps={steps} onHide={() => void services.dismissSteps()} />
          )}
          <Composer
            placeholder="Message Maxelle"
            start={start}
            onStarted={() => {
              setStart(undefined);
              navigation.setParams({ do: undefined, code: undefined });
            }}
            onSend={(text, files, mentions) => say('', text, undefined, false, files, mentions)}
          />
        </View>
      }
    >
      <View style={styles.top}>
        {waiting ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Waiting for you, ${waiting}`}
            onPress={() => router.push('/waiting')}
            style={styles.chip}
          >
            <T kind="small" style={{ color: colors.ink }}>
              Waiting for you · {waiting}
            </T>
          </Pressable>
        ) : null}
        {sync ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${sync}. Open settings`}
            onPress={() => router.push('/settings')}
            style={styles.chip}
          >
            <T kind="small" style={{ color: colors.inkSoft }}>
              {sync}
            </T>
          </Pressable>
        ) : null}
        {sync || computers === 'unknown' ? null : (
          <ComputerButton on={computers === 'on'} onPress={() => setWhere(true)} />
        )}
        <Round icon="settings" label="Settings" onPress={() => router.push('/settings')} />
      </View>
      <T kind="hero" style={[{ textAlign: 'center' }, short && styles.small]}>
        {first + '\n' + second}
      </T>
      <Notice text={cloud.error} />
      <View
        testID="portrait-room"
        style={styles.art}
        onLayout={({ nativeEvent: { layout } }) =>
          setRoom({ width: Math.round(layout.width), height: Math.round(layout.height) })
        }
      >
        {/* Out of the flow, so its size never changes the space it was measured from. */}
        <View pointerEvents="none" style={styles.centre}>
          {room.height ? <PixelPortrait size={size} /> : null}
        </View>
      </View>
      {outside ? <OutsideSheet event={outside} onClose={() => setShown('')} /> : null}
      {where ? <ComputersSheet onClose={() => setWhere(false)} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 8 },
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
  small: { fontSize: 25, lineHeight: 29 },
  // Takes what is left between the heading and the rows.
  art: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: 120, zIndex: -1 },
  centre: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, justifyContent: 'center' },
});
