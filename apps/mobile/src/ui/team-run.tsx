import type { Agent, Room } from '@maxelle/core';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Button, Card } from './controls';
import { Icon } from './icon';
import { Face } from './portrait';
import { T } from './text';
import { colors, target } from './theme';

const said = { todo: 'Next', doing: 'Now', done: 'Done' };

/** What several agents do together on the computer. Finished work is one line until it is opened. */
export function TeamRunCard({
  room: { team, teamStopped },
  agents,
  onStop,
}: {
  room: Room;
  agents: readonly Agent[];
  onStop: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (!team) return null;
  const { state, parts, lead, replies, limit, note } = team;
  const agentOf = (id: string) => agents.find((agent) => agent.id === id);
  const nameOf = (id: string) => agentOf(id)?.name ?? 'Agent';
  const done = parts.filter((part) => part.state === 'done');
  const left = parts.filter((part) => part.state !== 'done');
  const now = left.find((part) => part.state === 'doing');
  const over = state === 'done';
  if (over && !done.length) return null;
  const stopping = state === 'working' && teamStopped === team.id;
  const title = {
    asked: 'The team waits for a yes on your computer',
    working: stopping
      ? 'Pausing the team…'
      : now
        ? `${nameOf(now.agentId)} is working`
        : `${nameOf(lead)} is ${done.length ? 'checking the work' : 'leading'}`,
    paused: 'The team is paused',
    done: `The team did ${done.length} ${done.length === 1 ? 'part' : 'parts'}`,
  }[state];
  const shown = over ? (open ? done : []) : [...done.slice(-3), ...left];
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
        <>
          <T kind="label" accessibilityRole="header">
            {title}
          </T>
          {state === 'asked' ? null : (
            <T kind="small">
              {replies} of {limit} messages
            </T>
          )}
        </>
      )}
      {state === 'paused' ? (
        <T kind="note">{[note, 'Write a message and they go on.'].filter(Boolean).join(' ')}</T>
      ) : null}
      {shown.map((part) => (
        <View
          key={part.id}
          accessible
          accessibilityLabel={`${said[part.state]}: ${nameOf(part.agentId)}, ${part.text}`}
          style={styles.row}
        >
          <Face agent={agentOf(part.agentId)} size={26} />
          <T
            numberOfLines={2}
            style={[{ flex: 1 }, part.state !== 'doing' && { color: colors.muted }]}
          >
            <T kind="label">{nameOf(part.agentId)} </T>
            {part.text}
          </T>
          {part.state === 'done' ? <Icon name="check" size={15} color={colors.muted} /> : null}
        </View>
      ))}
      {state === 'working' && !stopping ? (
        <Button label="Pause" hint="Pauses the team on your computer" onPress={onStop} />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: target },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
});
