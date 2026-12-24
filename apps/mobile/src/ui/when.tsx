import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { dayKey, dayName, shiftDay } from '../logic/views';
import { Round } from './controls';
import { Icon } from './icon';
import { T } from './text';
import { colors, target } from './theme';

/** Shows what is chosen, and opens the choice under it. */
function Choice({
  label,
  value,
  open,
  onToggle,
  children,
}: {
  label: string;
  value: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <View style={{ gap: 6 }}>
      <T kind="small">{label}</T>
      <View style={styles.box}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label}, ${value}`}
          accessibilityState={{ expanded: open }}
          aria-expanded={open}
          onPress={onToggle}
          style={({ pressed }) => [styles.head, pressed && { opacity: 0.7 }]}
        >
          <T style={{ flex: 1 }}>{value}</T>
          <View style={{ transform: [{ rotate: open ? '-90deg' : '90deg' }] }}>
            <Icon name="right" size={16} color={colors.dim} />
          </View>
        </Pressable>
        {open ? <View style={styles.body}>{children}</View> : null}
      </View>
    </View>
  );
}

function Cell({
  text,
  label,
  selected,
  faint = false,
  onPress,
}: {
  text: string;
  label: string;
  selected: boolean;
  faint?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      aria-selected={selected}
      onPress={onPress}
      style={({ pressed }) => [styles.cell, pressed && { opacity: 0.6 }]}
    >
      <View style={[styles.inner, { backgroundColor: selected ? colors.solid : 'transparent' }]}>
        <T
          maxFontSizeMultiplier={1.3}
          style={{ color: selected ? colors.inverse : faint ? colors.dim : colors.ink }}
        >
          {text}
        </T>
      </View>
    </Pressable>
  );
}

/** Rows of equal cells. Widths in percent add up to more than a row on some screens. */
const Rows = ({ wide, children }: { wide: number; children: ReactNode[] }) =>
  Array.from({ length: Math.ceil(children.length / wide) }, (_, row) => (
    <View key={row} style={{ flexDirection: 'row' }}>
      {children.slice(row * wide, (row + 1) * wide)}
    </View>
  ));

const Clear = ({ label, onPress }: { label: string; onPress: () => void }) => (
  <Pressable accessibilityRole="button" onPress={onPress} style={styles.none}>
    <T kind="label">{label}</T>
  </Pressable>
);

const full = { weekday: 'long', month: 'long', day: 'numeric' } as const;

export function DateField({
  value,
  onChange,
  optional = false,
}: {
  value: string;
  onChange: (value: string) => void;
  optional?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState((value || dayKey(new Date())).slice(0, 7));
  const first = month + '-01';
  const monday = shiftDay(first, -((new Date(first + 'T12:00:00').getDay() + 6) % 7));
  const next = shiftDay(first, 32).slice(0, 7);
  const before = shiftDay(first, -1).slice(0, 7);
  const days = Array.from({ length: 42 }, (_, index) => shiftDay(monday, index)).filter(
    // Ends with the week in which the month ends.
    (_, index, all) => all[index - (index % 7)]!.slice(0, 7) <= month,
  );
  return (
    <Choice
      label="Date"
      value={value ? dayName(value, full) : 'No date'}
      open={open}
      onToggle={() => setOpen(!open)}
    >
      <View style={styles.month}>
        <T kind="label" style={{ flex: 1, color: colors.ink }}>
          {dayName(first, { month: 'long', year: 'numeric' })}
        </T>
        <Round icon="left" label="Previous month" plain onPress={() => setMonth(before)} />
        <Round icon="right" label="Next month" plain onPress={() => setMonth(next)} />
      </View>
      <View style={{ flexDirection: 'row' }} aria-hidden>
        {days.slice(0, 7).map((key) => (
          <T key={key} kind="small" maxFontSizeMultiplier={1.3} style={styles.weekday}>
            {dayName(key, { weekday: 'narrow' })}
          </T>
        ))}
      </View>
      <Rows wide={7}>
        {days.map((key) => (
          <Cell
            key={key}
            text={String(Number(key.slice(8)))}
            label={dayName(key, full)}
            selected={key === value}
            faint={key.slice(0, 7) !== month}
            onPress={() => {
              onChange(key);
              setMonth(key.slice(0, 7));
              setOpen(false);
            }}
          />
        ))}
      </Rows>
      {optional && value ? (
        <Clear
          label="No date"
          onPress={() => {
            onChange('');
            setOpen(false);
          }}
        />
      ) : null}
    </Choice>
  );
}

const two = (value: number) => String(value).padStart(2, '0');

/** Minutes go by fives. A time that came from elsewhere keeps its own until it is changed. */
export function TimeField({
  label,
  value,
  onChange,
  optional = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  optional?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [hour, minute] = value ? value.split(':') : [];
  return (
    <Choice label={label} value={value || 'No time'} open={open} onToggle={() => setOpen(!open)}>
      <T kind="small">Hour</T>
      <Rows wide={6}>
        {Array.from({ length: 24 }, (_, at) => two(at)).map((at) => (
          <Cell
            key={at}
            text={at}
            label={`Hour ${at}`}
            selected={at === hour}
            onPress={() => onChange(`${at}:${minute ?? '00'}`)}
          />
        ))}
      </Rows>
      <T kind="small">Minutes</T>
      <Rows wide={6}>
        {Array.from({ length: 12 }, (_, at) => two(at * 5)).map((at) => (
          <Cell
            key={at}
            text={at}
            label={`Minutes ${at}`}
            selected={at === minute}
            onPress={() => {
              onChange(`${hour ?? '09'}:${at}`);
              setOpen(false);
            }}
          />
        ))}
      </Rows>
      {optional && value ? (
        <Clear
          label="No time"
          onPress={() => {
            onChange('');
            setOpen(false);
          }}
        />
      ) : null}
    </Choice>
  );
}

const styles = StyleSheet.create({
  box: {
    borderRadius: 15,
    borderWidth: 1,
    borderColor: colors.edge,
    backgroundColor: colors.field,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 46,
    paddingHorizontal: 15,
  },
  body: { gap: 6, paddingHorizontal: 12, paddingBottom: 12 },
  month: { flexDirection: 'row', alignItems: 'center', paddingLeft: 4 },
  weekday: { flex: 1, textAlign: 'center' },
  cell: { flex: 1, height: target, alignItems: 'center', justifyContent: 'center' },
  inner: {
    minWidth: 40,
    height: 36,
    paddingHorizontal: 6,
    borderRadius: 18,
    // Android draws a background that changes without a border as a square.
    borderWidth: 1,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  none: { minHeight: target, alignItems: 'center', justifyContent: 'center' },
});
