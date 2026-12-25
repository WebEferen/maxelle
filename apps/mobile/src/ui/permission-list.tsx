import { useCallback, useState } from 'react';
import { Linking, StyleSheet, useWindowDimensions, View } from 'react-native';
import type { Access, Permission } from '../logic/permissions';
import { useServices, useWorkspace } from '../services/context';
import { Button, Line } from './controls';
import { Icon } from './icon';
import { T } from './text';
import { colors } from './theme';
import { useAccess } from './use-access';

export const refusedText = 'Off. You can turn it on in your phone’s settings.';
export const privacyPage = 'https://maxelle.ai/privacy';

/** The list of the introduction and of Settings. The system is asked only from a row. */
export function PermissionList() {
  const { permissions, store } = useServices();
  // The reminders switch of Settings changes what the first row says.
  const { notifications } = useWorkspace().settings;
  const read = useCallback(async () => {
    const states = await Promise.all(permissions.map((permission) => permission.read()));
    return Object.fromEntries(permissions.map(({ id }, index) => [id, states[index]!]));
  }, [permissions, store, notifications]);
  const [access, refresh] = useAccess<Record<string, Access>>(read);
  const [refused, setRefused] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const { width, fontScale } = useWindowDimensions();
  // Beside the button the words of a row would break apart, so the button goes under them.
  const stacked = width / fontScale < 340;

  const ask = async (permission: Permission) => {
    setBusy(true);
    const granted = await permission.ask().catch(() => false);
    const after = await refresh().catch(() => undefined);
    // Android lets an app ask again after one refusal, and the row still says what was answered.
    setRefused((list) => {
      const rest = list.filter((id) => id !== permission.id);
      return granted || after?.[permission.id] === 'on' ? rest : [...rest, permission.id];
    });
    setBusy(false);
  };

  return (
    <View style={{ gap: 10 }}>
      {permissions.map((permission, index) => {
        const { id, icon, title, use } = permission;
        const now = access?.[id];
        const state = now === 'ask' && refused.includes(id) ? 'off' : now;
        return (
          <View key={id} style={{ gap: 10 }}>
            {index ? <Line /> : null}
            <View style={[styles.row, stacked && { flexWrap: 'wrap' }]}>
              <Icon name={icon} />
              <View style={{ flex: 1 }}>
                <T kind="item">{title}</T>
                <T kind="small">{use}</T>
              </View>
              {stacked ? <View style={{ width: '100%', height: 0 }} /> : null}
              {state === 'ask' ? (
                <Button
                  label="Set up"
                  name={`Set up, ${title}`}
                  kind="secondary"
                  disabled={busy}
                  onPress={() => void ask(permission)}
                />
              ) : state === 'on' ? (
                <T kind="label" accessibilityLabel={`${title} is on`}>
                  On
                </T>
              ) : null}
            </View>
            {state === 'off' ? (
              <View style={styles.refused}>
                <T kind="small" accessibilityLiveRegion="polite" style={{ color: colors.ink }}>
                  {refusedText}
                </T>
                <Button
                  label="Open settings"
                  name={`Open settings for ${title}`}
                  kind="ghost"
                  onPress={() => void Linking.openSettings()}
                />
              </View>
            ) : null}
          </View>
        );
      })}
      <Button
        label="How Maxelle uses your data"
        kind="ghost"
        onPress={() => void Linking.openURL(privacyPage)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 },
  refused: { alignItems: 'flex-start', gap: 2, paddingLeft: 36 },
});
