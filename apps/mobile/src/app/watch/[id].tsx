import type { LiveScope } from '@maxelle/core';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppState, Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { createWatchView } from '../../logic/watch';
import { useComputers, useServices } from '../../services/context';
import { Button, Notice } from '../../ui/controls';
import { Icon } from '../../ui/icon';
import { RemoteHands } from '../../ui/remote-hands';
import { Screen } from '../../ui/screen';
import { T } from '../../ui/text';
import { colors, target } from '../../ui/theme';

const part = (value: number) => Math.min(1, Math.max(0, value));
/** Pixels asked for. Enough to read a line after zooming in. */
const width = 1280;
const scopes: [scope: LiveScope, label: string][] = [
  ['screen', 'Whole screen'],
  ['window', 'Browser'],
];

/** The screen of one of the person's computers, as it is now, to look at and to use. */
export default function Watch() {
  const { id, see } = useLocalSearchParams<{ id: string; see?: string }>();
  const { watch } = useServices();
  const computer = useComputers().list.find((entry) => entry.id === id);
  const [view] = useState(() => createWatchView(watch));
  const state = useSyncExternalStore(view.subscribe, () => view.state);
  const [scope, setScope] = useState<LiveScope>(see === 'browser' ? 'window' : 'screen');
  const [wide, setWide] = useState(0);
  const { phase, picture, note, mine, may, ask, told } = state;

  const open = (next: LiveScope) => {
    setScope(next);
    void view.open(id, next, width);
  };
  useEffect(() => {
    open(scope);
    // Also when the phone locks or the app goes behind another one.
    const left = AppState.addEventListener('change', (next) => {
      if (next === 'background') view.close();
    });
    return () => {
      left.remove();
      view.close();
    };
  }, [view]);

  const size = { width: wide, height: picture ? (wide * picture.height) / picture.width : 0 };
  const spot = ({ locationX, locationY }: { locationX: number; locationY: number }) =>
    [part(locationX / size.width), part(locationY / size.height)] as const;

  return (
    <Screen back title={computer?.name ?? 'Your computer'}>
      <View style={styles.pair} accessibilityRole="radiogroup" accessibilityLabel="What to see">
        {scopes.map(([value, label]) => (
          <Pressable
            key={value}
            accessibilityRole="radio"
            accessibilityState={{ checked: scope === value }}
            aria-checked={scope === value}
            onPress={() => open(value)}
            style={[styles.choice, scope === value && styles.chosen]}
          >
            <T kind="label" style={{ color: scope === value ? colors.inverse : colors.ink }}>
              {label}
            </T>
          </Pressable>
        ))}
      </View>
      <View
        onLayout={({ nativeEvent }) => setWide(nativeEvent.layout.width)}
        onTouchStart={() => view.touched()}
        style={[styles.screen, { aspectRatio: picture ? picture.width / picture.height : 16 / 10 }]}
      >
        {picture ? (
          <ScrollView
            // Two fingers bring a part of the screen closer.
            maximumZoomScale={5}
            minimumZoomScale={1}
            showsHorizontalScrollIndicator={false}
            showsVerticalScrollIndicator={false}
          >
            <Pressable
              accessibilityRole={mine ? 'button' : 'image'}
              accessibilityLabel={
                scope === 'screen' ? 'Screen of your computer' : 'Browser of your computer'
              }
              accessibilityHint={mine ? 'Touch to click there' : undefined}
              onPress={({ nativeEvent }) => mine && view.tap(...spot(nativeEvent))}
              onLongPress={({ nativeEvent }) => mine && view.tap(...spot(nativeEvent), 'right')}
              style={size}
            >
              <Image source={{ uri: picture.uri }} style={size} fadeDuration={0} />
            </Pressable>
          </ScrollView>
        ) : (
          <View style={styles.empty}>
            <Icon name="computer" size={28} />
            {phase === 'closed' ? null : (
              <T kind="note" accessibilityLiveRegion="polite">
                {note ? '' : phase === 'opening' ? 'Connecting' : 'Waiting for the picture'}
              </T>
            )}
          </View>
        )}
      </View>
      <Notice text={note} />
      {phase === 'closed' ? (
        <Button label={note ? 'Try again' : 'Watch'} onPress={() => open(scope)} />
      ) : (
        <>
          <Notice text={told} />
          <RemoteHands ask={ask} mine={mine} hands={view} />
          {may ? (
            <Button
              label={mine ? 'Give back' : 'Take over'}
              onPress={() => (mine ? view.give() : view.take())}
            />
          ) : null}
          <T kind="small">
            {mine
              ? 'Agents wait. Touch and hold for a right click. Using the mouse there takes control back.'
              : may
                ? 'Your computer shows that you are watching.'
                : 'To use it from here, turn on Control of this computer there, next to this phone.'}
          </T>
          <Button label="Stop watching" kind="secondary" onPress={() => view.close()} />
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  pair: { flexDirection: 'row', gap: 8 },
  choice: {
    flex: 1,
    minHeight: target,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.edge,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chosen: { backgroundColor: colors.solid },
  screen: { borderRadius: 14, overflow: 'hidden', backgroundColor: colors.soft },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 },
});
