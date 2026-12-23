import { Pressable, StyleSheet, View } from 'react-native';
import type { IconName } from '../../../../packages/design-system/icons';
import { Icon } from './icon';
import { T } from './text';
import { colors } from './theme';

export function MenuRow({
  icon,
  title,
  note,
  onPress,
  next = false,
}: {
  icon: IconName;
  title: string;
  note?: string | undefined;
  onPress: () => void;
  /** Opens another page of the same menu. */
  next?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={note ? `${title}, ${note}` : title}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}
    >
      <View style={styles.tile}>
        <Icon name={icon} size={19} />
      </View>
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
