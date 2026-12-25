import { namesOf, type Agent, type Room, type TeamPart } from '@maxelle/core';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Card, Round } from './controls';
import { Icon } from './icon';
import { Face } from './portrait';
import { T } from './text';
import { colors, target } from './theme';
import { Surface } from './surface';
import { useNow } from './use-now';

const said = { todo: 'Next', doing: 'Now', done: 'Done' };

const turnMs = 4000;

/** What several agents do together. One line until it is opened. */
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
  const [turn, setTurn] = useState(0);
  const now = useNow();
  if (!team) return null;
  const { state, parts, lead, note } = team;
  const agentOf = (id: string) => agents.find((agent) => agent.id === id);
  const nameOf = (id: string) => agentOf(id)?.name ?? 'Agent';
  const done = parts.filter((part) => part.state === 'done');
  const left = parts.filter((part) => part.state !== 'done');
  const doing = left.filter((part) => part.state === 'doing');
  const count = doing.length;
  useEffect(() => {
    if (count < 2) return;
    const timer = setInterval(() => setTurn((turn) => turn + 1), turnMs);
    return () => clearInterval(timer);
  }, [count]);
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
      : count
        ? `${namesOf(doing.map((part) => nameOf(part.agentId)))} ${count > 1 ? 'are' : 'is'} working`
        : `${nameOf(lead)} is ${done.length ? 'checking the work' : 'leading'}`,
    paused: 'The team is paused',
    done: `The team did ${done.length} ${done.length === 1 ? 'part' : 'parts'}`,
  }[state];
  const row = (part: TeamPart) => {
    const asks = part.from && part.from !== part.agentId ? ` for ${nameOf(part.from)}` : '';
    return (
      <View
        key={part.id}
        accessible
        accessibilityLabel={`${said[part.state]}: ${nameOf(part.agentId)}${asks}, ${part.text}`}
        style={styles.row}
      >
        <Face agent={agentOf(part.agentId)} size={26} />
        <T
          numberOfLines={2}
          style={[{ flex: 1 }, part.state !== 'doing' && { color: colors.muted }]}
        >
          <T kind="label">
            {nameOf(part.agentId)}
            {asks}{' '}
          </T>
          {part.text}
        </T>
        {part.state === 'done' ? <Icon name="check" size={15} color={colors.muted} /> : null}
      </View>
    );
  };
  if (over)
    return (
      <Card>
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
        {open ? done.map(row) : null}
      </Card>
    );
  const joining = [...new Set(left.map((part) => part.agentId))].filter(
    (id) => !agentIds.includes(id),
  );
  // With several at work their parts take turns in the one line.
  const current = stopping ? undefined : doing[turn % (count || 1)];
  const faces = current
    ? [current, ...doing.filter((part) => part !== current)].map((part) => part.agentId)
    : state === 'asked'
      ? joining
      : [lead];
  const about =
    state === 'asked'
      ? `${namesOf(joining.map(nameOf))} would read this conversation with a model of another company.`
      : state === 'paused'
        ? note || 'Go on, or write what they should know first.'
        : quiet
          ? 'Nothing new for a while. Your computer may be closed.'
          : '';
  return (
    <View style={{ marginBottom: 8 }}>
      <Surface radius={22} style={styles.bar}>
        <View style={styles.line}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={title}
            accessibilityHint="Shows who does what"
            accessibilityState={{ expanded: open }}
            aria-expanded={open}
            onPress={() => setOpen(!open)}
            style={styles.open}
          >
            <View style={styles.faces}>
              {faces.slice(0, 3).map((id, index) => (
                <View key={id} style={index ? styles.next : null}>
                  <Face agent={agentOf(id)} size={26} />
                </View>
              ))}
            </View>
            <T numberOfLines={1} style={{ flex: 1, color: colors.muted }}>
              <T kind="label" style={{ color: colors.ink }}>
                {current ? nameOf(current.agentId) + ' ' : title}
              </T>
              {current?.text}
            </T>
          </Pressable>
          {state === 'working' && !stopping && !quiet ? (
            <Round icon="pause" label="Pause" plain onPress={onStop} />
          ) : null}
        </View>
        {about ? <T kind="note">{about}</T> : null}
        {open ? (
          <ScrollView style={styles.list} contentContainerStyle={{ gap: 10 }}>
            {[...done, ...left].map(row)}
          </ScrollView>
        ) : null}
        {state !== 'working' || quiet ? (
          <View style={styles.actions}>
            <Button label={state === 'asked' ? 'Start' : 'Go on here'} onPress={onGoOn} />
            <Button
              label={state === 'asked' ? 'Not now' : 'Finish here'}
              kind="ghost"
              onPress={onEnd}
            />
          </View>
        ) : null}
      </Surface>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { paddingHorizontal: 12, paddingVertical: 4, gap: 6 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  open: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: target },
  faces: { flexDirection: 'row' },
  next: { marginLeft: -8 },
  list: { maxHeight: 260, marginBottom: 8 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: target },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingBottom: 8 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
});
