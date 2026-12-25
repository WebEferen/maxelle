import type { Agent, Room } from '@maxelle/core';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Button, Card } from './controls';
import { Icon } from './icon';
import { Face } from './portrait';
import { T } from './text';
import { colors, target } from './theme';
import { useNow } from './use-now';

const said = { todo: 'Next', doing: 'Now', done: 'Done' };

/** What several agents do together on the computer. Finished work is one line until it is opened. */
export function TeamRunCard({
  room: { team, teamStopped, agentIds, messages },
  agents,
  onStop,
  onGoOn,
  onEnd,
}: {
  room: Room;
  agents: readonly Agent[];
  onStop: () => void;
  onGoOn: () => void;
  onEnd: () => void;
}) {
  const [open, setOpen] = useState(false);
  const now = useNow();
  if (!team) return null;
  const { state, parts, lead, replies, limit, note } = team;
  const agentOf = (id: string) => agents.find((agent) => agent.id === id);
  const nameOf = (id: string) => agentOf(id)?.name ?? 'Agent';
  const done = parts.filter((part) => part.state === 'done');
  const left = parts.filter((part) => part.state !== 'done');
  const doing = left.find((part) => part.state === 'doing');
  const over = state === 'done';
  // The computer that worked on it was probably closed.
  const last = Date.parse(messages.at(-1)?.createdAt ?? '') || now.getTime();
  const quiet = state === 'working' && now.getTime() - last > 5 * 60_000;
  if (over && !done.length) return null;
  const stopping = state === 'working' && teamStopped === team.id;
  const title = {
    asked: 'Start the team?',
    working: stopping
      ? 'Pausing the team…'
      : doing
        ? `${nameOf(doing.agentId)} is working`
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
        <T kind="note">{note || 'Go on, or write what they should know first.'}</T>
      ) : null}
      {quiet ? <T kind="note">Nothing new for a while. Your computer may be closed.</T> : null}
      {state === 'asked' ? (
        <T kind="note">
          {[...new Set(left.map((part) => part.agentId))]
            .filter((id) => !agentIds.includes(id))
            .map(nameOf)
            .join(' and ')}{' '}
          would read this conversation with a model of another company.
        </T>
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
        <Button label="Pause" hint="Pauses the team" onPress={onStop} />
      ) : null}
      {state === 'paused' || state === 'asked' || quiet ? (
        <View style={styles.actions}>
          <Button label={state === 'asked' ? 'Start' : 'Go on here'} onPress={onGoOn} />
          <Button
            label={state === 'asked' ? 'Not now' : 'Finish here'}
            kind="ghost"
            onPress={onEnd}
          />
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: target },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
});
