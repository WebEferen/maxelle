import { approveOverlap, keepOverlap, nextOverlap, type Overlap } from '@maxelle/core';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useServices, useWorkspace } from '../services/context';
import { dayLabel } from '../logic/views';
import { Button, Card, Empty, Notice } from '../ui/controls';
import { Screen } from '../ui/screen';
import { T } from '../ui/text';
import { colors } from '../ui/theme';
import { useNow } from '../ui/use-now';

export default function Clash() {
  const workspace = useWorkspace();
  const { store } = useServices();
  const router = useRouter();
  const now = useNow();
  const overlap = nextOverlap(workspace, now);
  const [error, setError] = useState('');
  const close = () => (router.canGoBack() ? router.back() : router.replace('/activity'));

  if (!overlap)
    return (
      <Screen back>
        <Empty title="No clash" text="Nothing in the coming week overlaps." />
      </Screen>
    );
  const { event, other, slot, key } = overlap;
  const moved =
    slot.date === event.date ? slot.start : `${dayLabel(slot.date, now)}, ${slot.start}`;
  const answer = async (move: boolean) => {
    try {
      await store.update((current) =>
        move ? approveOverlap(current, { key, slot }, new Date()) : keepOverlap(current, key),
      );
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'That did not work.');
    }
  };

  return (
    <Screen back>
      <T kind="label">{dayLabel(event.date, now)}</T>
      <T kind="title">
        {other.title} and {event.title} overlap.
      </T>
      <Timeline overlap={overlap} />
      {slot.date === event.date ? null : (
        <T kind="note">
          {event.title} would move to {moved}.
        </T>
      )}
      <View style={{ flex: 1 }} />
      <Card>
        <T kind="heading">
          Move {event.title} to {moved}
        </T>
        <T kind="note">It is the next free time in your calendar.</T>
        <Button label="Move it" onPress={() => void answer(true)} />
        <Button label="Leave as it is" kind="secondary" onPress={() => void answer(false)} />
        <T kind="small">It changes your calendar. You tell the other people yourself.</T>
      </Card>
      <Notice text={error} />
    </Screen>
  );
}

const hour = 96;
const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

/** The day of the clash on an hour grid: what stays, what is in the way, and where it would go. */
function Timeline({ overlap }: { overlap: Overlap }) {
  const { event, other, slot } = overlap;
  const moves = slot.date === event.date;
  const ends = [other.end, event.end, ...(moves ? [slot.end] : [])].map(minutes);
  const first = Math.floor(Math.min(minutes(other.start), minutes(event.start)) / 60);
  const last = Math.ceil(Math.max(...ends) / 60);
  const hours = Array.from({ length: last - first + 1 }, (_, index) => first + index);
  const place = (start: string, end: string) => ({
    top: ((minutes(start) - first * 60) / 60) * hour + 8,
    minHeight: Math.max(((minutes(end) - minutes(start)) / 60) * hour, 44),
  });
  return (
    <View style={{ height: (last - first) * hour + 40 }}>
      {hours.map((value, index) => (
        <View
          key={value}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.hour, { top: index * hour }]}
        >
          <T kind="small" style={{ width: 46 }} maxFontSizeMultiplier={1.3}>
            {value}:00
          </T>
          <View style={styles.rule} />
        </View>
      ))}
      <View style={styles.columns}>
        <View style={styles.column}>
          <Block title={other.title} start={other.start} end={other.end} place={place} solid />
        </View>
        <View style={styles.column}>
          <Block title={event.title} start={event.start} end={event.end} place={place} leaving />
          {moves ? (
            <Block title={event.title} start={slot.start} end={slot.end} place={place} marked />
          ) : null}
        </View>
      </View>
    </View>
  );
}

function Block({
  title,
  start,
  end,
  place,
  solid = false,
  leaving = false,
  marked = false,
}: {
  title: string;
  start: string;
  end: string;
  place: (start: string, end: string) => { top: number; minHeight: number };
  solid?: boolean;
  leaving?: boolean;
  marked?: boolean;
}) {
  const ink = solid ? colors.inverse : leaving ? colors.muted : colors.ink;
  return (
    <View
      accessible
      accessibilityLabel={`${title}, ${start} to ${end}${marked ? ', the new time' : ''}`}
      style={[
        styles.block,
        place(start, end),
        solid && { backgroundColor: colors.solid, borderColor: colors.solid },
        leaving && { borderStyle: 'dashed' },
        marked && { borderColor: colors.ink, backgroundColor: '#3a3a3a' },
      ]}
    >
      <T kind="item" numberOfLines={2} style={{ color: ink }}>
        {title}
      </T>
      <T kind="small" style={{ color: ink }}>
        {start} to {end}
      </T>
    </View>
  );
}

const styles = StyleSheet.create({
  hour: { position: 'absolute', left: 0, right: 0, flexDirection: 'row', gap: 12 },
  rule: { flex: 1, height: 1, marginTop: 8, backgroundColor: colors.line },
  columns: { flexDirection: 'row', gap: 10, marginLeft: 58, height: '100%' },
  column: { flex: 1 },
  block: {
    position: 'absolute',
    left: 0,
    right: 0,
    paddingVertical: 6,
    paddingHorizontal: 11,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: '#9a9a9a',
  },
});
