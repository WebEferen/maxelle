import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { planDates, usageTiles, type AccountUsage } from '../logic/usage';
import { useCloud, useServices } from '../services/context';
import { Card } from './controls';
import { T } from './text';
import { useNow } from './use-now';

/** This month of the account, to read. */
export function MonthTiles() {
  const { account } = useServices();
  const { state, last } = useCloud();
  // After a sync went through, so a sign-in that no longer works is told by syncing alone.
  const synced = state === 'on' && !!last;
  const now = useNow();
  const [usage, setUsage] = useState<AccountUsage>();
  useEffect(() => {
    let gone = false;
    if (synced)
      account
        .usage()
        .then((next) => !gone && setUsage(next))
        .catch(() => {});
    return () => {
      gone = true;
    };
  }, [account, synced]);
  if (state !== 'on' || !usage) return null;
  const tiles = usageTiles(usage, now);
  const dates = planDates(usage.billing);
  if (!tiles.length && !dates) return null;
  return (
    <View style={{ gap: 8 }}>
      <T kind="label" accessibilityRole="header">
        This month
      </T>
      <View style={styles.tiles}>
        {tiles.map(({ title, value, note }) => (
          <View
            key={title}
            accessible
            accessibilityLabel={`${title}: ${value}. ${note}`}
            style={styles.tile}
          >
            <Card style={{ flexGrow: 1 }}>
              <T kind="small">{title}</T>
              <T kind="heading">{value}</T>
              <T kind="small">{note}</T>
            </Card>
          </View>
        ))}
      </View>
      {dates ? <T kind="small">{dates}</T> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tile: { flexGrow: 1, flexBasis: '45%' },
});
