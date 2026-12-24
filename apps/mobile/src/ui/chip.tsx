import { Pressable } from 'react-native';
import { T } from './text';
import { colors, target } from './theme';

/** One of a few choices that stand side by side. */
export function Chip({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      aria-selected={selected}
      onPress={onPress}
      style={{
        minHeight: target,
        justifyContent: 'center',
        paddingHorizontal: 14,
        borderRadius: target / 2,
        // Android draws a background that changes without a border as a square.
        borderWidth: 1,
        borderColor: 'transparent',
        backgroundColor: selected ? colors.raised : 'transparent',
      }}
    >
      <T kind="label" style={selected && { color: colors.ink }}>
        {label}
      </T>
    </Pressable>
  );
}
