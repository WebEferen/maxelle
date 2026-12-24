import type { ChecklistItem } from '@maxelle/core';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Card } from './controls';
import { Icon } from './icon';
import { T } from './text';
import { colors, target } from './theme';

const said = { todo: 'To do', doing: 'Now', done: 'Done' };

/** The list an agent keeps in this chat. A finished list is one line until it is opened. */
export function TaskList({ list }: { list: readonly ChecklistItem[] }) {
  const [open, setOpen] = useState(false);
  if (!list.length) return null;
  const done = list.filter(({ state }) => state === 'done').length;
  const over = done === list.length;
  const title = over
    ? `${done} ${done === 1 ? 'step' : 'steps'} done`
    : `${done} of ${list.length} done`;
  return (
    <Card>
      {over ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          aria-expanded={open}
          onPress={() => setOpen(!open)}
          style={styles.head}
        >
          <Icon name="check" size={17} />
          <T kind="label">{title}</T>
        </Pressable>
      ) : (
        <T kind="label" accessibilityRole="header">
          {title}
        </T>
      )}
      {!over || open
        ? list.map(({ id, text, state }) => (
            <View
              key={id}
              accessible
              accessibilityLabel={`${said[state]}: ${text}`}
              style={styles.row}
            >
              <View
                style={[
                  styles.mark,
                  state === 'doing' && styles.doing,
                  state === 'done' && styles.done,
                ]}
              >
                {state === 'done' ? <Icon name="check" size={11} color={colors.inverse} /> : null}
              </View>
              <T style={[{ flex: 1 }, state === 'done' && { color: colors.muted }]}>{text}</T>
            </View>
          ))
        : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: target },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  mark: {
    width: 16,
    height: 16,
    borderRadius: 8,
    marginTop: 3,
    borderWidth: 1,
    borderColor: colors.dim,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doing: { borderColor: colors.ink, borderWidth: 4 },
  done: { borderColor: colors.solid, backgroundColor: colors.solid },
});
