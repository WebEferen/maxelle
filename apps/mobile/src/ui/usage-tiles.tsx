import { usage, type Workspace } from '@maxelle/core';
import { StyleSheet, View } from 'react-native';
import { T } from './text';

const shades = ['rgba(255, 255, 255, 0.06)', '#4a4a4a', '#7c7c7c', '#b4b4b4', '#f4f4f4'];
const several = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** One square per day. Columns are weeks, rows run from Monday. */
export function UsageTiles({ workspace, now }: { workspace: Workspace; now: Date }) {
  const { weeks, messages, answers, activeDays } = usage(workspace, now, 16);
  const summary = activeDays
    ? `${several(messages, 'message')} from you and ${several(answers, 'answer')} on ${several(activeDays, 'day')} in the last ${weeks.length} weeks.`
    : 'Days when you talk to your agents light up here.';
  return (
    <View style={{ gap: 10 }}>
      <T kind="label" accessibilityRole="header">
        Your days with Maxelle
      </T>
      {/* The sentence below says the same, so a screen reader skips the drawing. */}
      <View
        testID="usage-tiles"
        style={styles.weeks}
        aria-hidden
        importantForAccessibility="no-hide-descendants"
      >
        {weeks.map((week) => (
          <View key={week[0]!.date} style={styles.week}>
            {week.map((day) => (
              <View
                key={day.date}
                style={[styles.day, { backgroundColor: shades[day.level]! }]}
              />
            ))}
          </View>
        ))}
      </View>
      <T kind="small">{summary}</T>
    </View>
  );
}

const styles = StyleSheet.create({
  weeks: { flexDirection: 'row', gap: 4, maxWidth: 460 },
  week: { flex: 1, gap: 4 },
  day: { aspectRatio: 1, borderRadius: 4 },
});
