import { useRouter, type Href } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { IconName } from '../../../../packages/design-system/icons';
import { computerHours } from '../../../../packages/sync/plan';
import { advice, lastSeen, stateWords, type ComputerState } from '../logic/presence';
import { duration, type AccountUsage } from '../logic/usage';
import { useCloud, useComputers, useServices } from '../services/context';
import { Button } from './controls';
import { Icon } from './icon';
import { Sheet } from './sheet';
import { T } from './text';
import { useNow } from './use-now';

const icons: Record<ComputerState, IconName> = {
  on: 'computerOn',
  off: 'computerOff',
  unknown: 'computer',
};

function Row({
  icon,
  title,
  note,
  onSee,
}: {
  icon: IconName;
  title: string;
  note: string;
  onSee?: (() => void) | undefined;
}) {
  return (
    <View style={styles.row}>
      <View accessible accessibilityLabel={`${title}. ${note}`} style={[styles.row, { flex: 1 }]}>
        <Icon name={icon} size={22} />
        <View style={{ flex: 1 }}>
          <T kind="item">{title}</T>
          <T kind="small">{note}</T>
        </View>
      </View>
      {onSee ? <Button label="See" name={`See ${title}`} kind="secondary" onPress={onSee} /> : null}
    </View>
  );
}

export function ComputersSheet({ onClose }: { onClose: () => void }) {
  const { account } = useServices();
  const router = useRouter();
  const see = (path: Href) => () => {
    onClose();
    router.push(path);
  };
  const { list, all } = useComputers();
  const { work, plan } = useCloud();
  const now = useNow();
  const [usage, setUsage] = useState<AccountUsage>();
  useEffect(() => {
    void account
      .usage()
      .then(setUsage)
      .catch(() => {});
  }, [account]);
  const hours = computerHours[plan];
  const left = usage?.computerSeconds;
  const used =
    hours && left !== undefined
      ? `. ${duration(Math.max(0, hours * 3600 - left))} of ${hours} h used this month`
      : '';
  return (
    <Sheet onClose={onClose}>
      <View style={{ gap: 12 }}>
        <T kind="heading" accessibilityRole="header">
          Where Maxelle works
        </T>
        {list.map(({ id, name, state, seen }) => (
          <Row
            key={id}
            icon={icons[state]}
            title={name}
            note={stateWords[state] + (seen ? `. ${lastSeen(seen, now)}` : '')}
            onSee={state === 'on' ? see(`/watch/${encodeURIComponent(id)}`) : undefined}
          />
        ))}
        <Row
          icon="cloud"
          title="Maxelle in the cloud"
          note={(work?.on ? 'Work in the cloud is on' : 'Work in the cloud is off') + used}
        />
        {hours ? (
          <Row
            icon="computer"
            title="Cloud computer"
            note="A desktop of your own on the internet"
            onSee={see('/computer')}
          />
        ) : null}
        <T kind="note">{advice(all, !!work?.on, plan)}</T>
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
});
