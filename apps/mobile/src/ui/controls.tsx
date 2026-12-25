import { LinearGradient } from 'expo-linear-gradient';
import type { ComponentRef, ReactNode, Ref } from 'react';
import {
  Pressable,
  StyleSheet,
  Switch,
  TextInput,
  View,
  type GestureResponderEvent,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import type { IconName } from '../../../../packages/design-system/icons';
import { EmptyArt, type EmptyArtName } from './empty-art';
import { Icon } from './icon';
import { T } from './text';
import { caret, colors, fonts, target } from './theme';

type Kind = 'primary' | 'secondary' | 'ghost';

export function Button({
  label,
  onPress,
  kind = 'primary',
  disabled = false,
  style,
  hint,
  name,
}: {
  label: string;
  /** What a screen reader says, when the label alone does not tell buttons apart. */
  name?: string;
  onPress: (event: GestureResponderEvent) => void;
  kind?: Kind;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  hint?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityState={{ disabled }}
      accessibilityHint={hint}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        styles[kind],
        (pressed || disabled) && { opacity: disabled ? 0.45 : 0.75 },
        style,
      ]}
    >
      <T kind="label" style={{ color: kind === 'primary' ? colors.inverse : colors.ink }}>
        {label}
      </T>
    </Pressable>
  );
}

export function Round({
  icon,
  label,
  onPress,
  solid = false,
  plain = false,
  disabled = false,
  ref,
  children,
}: {
  icon: IconName;
  label: string;
  onPress: (event: GestureResponderEvent) => void;
  solid?: boolean;
  plain?: boolean;
  disabled?: boolean;
  ref?: Ref<ComponentRef<typeof View>>;
  /** In place of the icon, for one that changes in front of the person. */
  children?: ReactNode;
}) {
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.round,
        solid && styles.primary,
        plain && { borderColor: 'transparent' },
        (pressed || disabled) && { opacity: disabled ? 0.45 : 0.75 },
      ]}
    >
      {children ?? <Icon name={icon} color={solid ? colors.inverse : colors.ink} />}
    </Pressable>
  );
}

/** A raised surface with a lit edge. Lists stay on the background, without one. */
export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <LinearGradient
      colors={['#6a6a6a', '#333333', '#2c2c2c', '#4c4c4c']}
      locations={[0, 0.35, 0.7, 1]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={[styles.edge, style]}
    >
      <LinearGradient
        colors={['#2a2a2a', '#1b1b1b', '#222222']}
        locations={[0, 0.45, 1]}
        start={{ x: 0.2, y: 0 }}
        end={{ x: 0.8, y: 1 }}
        style={styles.card}
      >
        {children}
      </LinearGradient>
    </LinearGradient>
  );
}

/** The floating surfaces: the message bar and the tab bar. */
export function Glass({
  children,
  radius,
  style,
}: {
  children: ReactNode;
  radius: number;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <LinearGradient
      colors={['#969696', '#515151', '#303030', '#494949', '#737373']}
      locations={[0, 0.13, 0.41, 0.73, 0.97]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={{ borderRadius: radius, padding: 1 }}
    >
      <LinearGradient
        colors={['#404040', '#222222', '#1e1e1e', '#333333']}
        locations={[0, 0.26, 0.65, 1]}
        start={{ x: 0.3, y: 0 }}
        end={{ x: 0.7, y: 1 }}
        style={[{ borderRadius: radius - 1 }, style]}
      >
        {children}
      </LinearGradient>
    </LinearGradient>
  );
}

export const Line = () => <View style={styles.line} />;

export function Field({
  label,
  hideLabel = false,
  ...props
}: TextInputProps & { label: string; hideLabel?: boolean }) {
  return (
    <View style={{ gap: 6 }}>
      {hideLabel ? null : <T kind="small">{label}</T>}
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={colors.dim}
        maxFontSizeMultiplier={2}
        keyboardAppearance="dark"
        {...caret}
        {...props}
        style={[styles.field, props.multiline && { minHeight: 96, paddingTop: 12 }, props.style]}
      />
    </View>
  );
}

export function SwitchRow({
  title,
  hint,
  value,
  onChange,
  disabled = false,
  children,
}: {
  title: string;
  hint: string;
  value: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  /** Under the hint, such as a way to read more. */
  children?: ReactNode;
}) {
  return (
    <View style={styles.row}>
      <View style={{ flex: 1 }}>
        <T kind="item">{title}</T>
        <T kind="small">{hint}</T>
        {children}
      </View>
      <Switch
        accessibilityLabel={title}
        accessibilityHint={hint}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        trackColor={{ false: '#3a3a3a', true: '#8c8c8c' }}
        thumbColor={colors.solid}
        ios_backgroundColor="#3a3a3a"
      />
    </View>
  );
}

/** A title with a line under it, and optionally something to do with it. */
export function Row({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children?: ReactNode;
}) {
  return (
    <View style={styles.row}>
      <View style={{ flex: 1, minWidth: 150 }}>
        <T kind="item">{title}</T>
        {hint ? <T kind="small">{hint}</T> : null}
      </View>
      {children}
    </View>
  );
}

/** Says a failure or a change of state where it happened. */
export function Notice({ text }: { text: string }) {
  if (!text) return null;
  return (
    <T kind="note" accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.notice}>
      {text}
    </T>
  );
}

export function Empty({
  title,
  text,
  art,
  children,
}: {
  title: string;
  text: string;
  art?: EmptyArtName;
  children?: ReactNode;
}) {
  return (
    <View style={styles.empty}>
      {art ? <EmptyArt name={art} /> : null}
      <T kind="heading" accessibilityRole="header" style={{ textAlign: 'center' }}>
        {title}
      </T>
      <T kind="note" style={{ textAlign: 'center' }}>
        {text}
      </T>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: target,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primary: { backgroundColor: colors.solid, borderColor: '#f4f4f4' },
  secondary: { backgroundColor: colors.raised, borderColor: colors.edge },
  ghost: { borderColor: 'transparent' },
  round: {
    width: target,
    height: target,
    borderRadius: target / 2,
    borderWidth: 1,
    borderColor: colors.edge,
    alignItems: 'center',
    justifyContent: 'center',
  },
  edge: { borderRadius: 22, padding: 1 },
  card: {
    flexGrow: 1,
    borderRadius: 21,
    padding: 16,
    gap: 10,
    overflow: 'hidden',
  },
  line: { height: 1, backgroundColor: colors.line },
  field: {
    minHeight: 46,
    paddingHorizontal: 15,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: colors.edge,
    backgroundColor: colors.field,
    color: colors.ink,
    fontFamily: fonts.body,
    fontSize: 16,
  },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 12, minHeight: 48 },
  notice: { color: colors.ink },
  empty: { alignItems: 'center', gap: 10, paddingVertical: 36, paddingHorizontal: 24 },
});
