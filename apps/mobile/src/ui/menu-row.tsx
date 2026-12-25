import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View, type GestureResponderEvent } from 'react-native';
import type { IconName } from '../../../../packages/design-system/icons';
import { Icon } from './icon';
import { T } from './text';
import { colors } from './theme';

export function MenuRow({
  icon,
  leading,
  title,
  note,
  onPress,
  next = false,
  selected,
}: {
  /** Left out for a choice that is not made. */
  icon?: IconName | undefined;
  /** In place of the icon, such as a face. */
  leading?: ReactNode;
  title: string;
  note?: string | undefined;
  onPress: (event: GestureResponderEvent) => void;
  /** Opens another page of the same menu. */
  next?: boolean;
  /** Set on the rows of a choice. */
  selected?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={note ? `${title}, ${note}` : title}
      accessibilityState={selected === undefined ? undefined : { selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}
    >
      {leading ?? <View style={styles.tile}>{icon ? <Icon name={icon} size={19} /> : null}</View>}
      <View style={{ flex: 1 }}>
        <T kind="item">{title}</T>
        {note ? <T kind="small">{note}</T> : null}
      </View>
      {next ? <Icon name="right" size={16} color={colors.inkSoft} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 },
  tile: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.soft,
  },
});
