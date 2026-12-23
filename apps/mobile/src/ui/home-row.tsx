import type { ComponentRef, ReactNode, Ref } from 'react';
import { Pressable, StyleSheet, View, type GestureResponderEvent } from 'react-native';
import { Icon } from './icon';
import { Surface } from './surface';
import { T } from './text';
import { colors } from './theme';

/** One line of glass above the message input: something to look at or do next. */
export function HomeRow({
  leading,
  title,
  note,
  label,
  onPress,
  ref,
}: {
  leading: ReactNode;
  title: string;
  note: string;
  label: string;
  onPress?: ((event: GestureResponderEvent) => void) | undefined;
  ref?: Ref<ComponentRef<typeof View>>;
}) {
  return (
    <Surface radius={29}>
      <Pressable
        ref={ref}
        accessibilityRole={onPress ? 'button' : undefined}
        accessibilityLabel={label}
        accessible
        disabled={!onPress}
        onPress={onPress}
        style={styles.row}
      >
        {leading}
        <View style={{ flex: 1 }}>
          <T kind="item" numberOfLines={1} maxFontSizeMultiplier={1.6}>
            {title}
          </T>
          <T kind="small" numberOfLines={1} maxFontSizeMultiplier={1.6} style={styles.note}>
            {note}
          </T>
        </View>
        {onPress ? <Icon name="right" size={16} color={colors.inkSoft} /> : null}
      </Pressable>
    </Surface>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 56,
    paddingVertical: 6,
    paddingLeft: 14,
    paddingRight: 18,
  },
  note: { color: colors.inkSoft },
});
