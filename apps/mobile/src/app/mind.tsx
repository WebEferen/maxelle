import {
  askMind,
  dropMindAsk,
  latestMind,
  mindGroupNames,
  mindGroups,
  mindSnapshotLimits,
  type MindGroup,
  type MindRequest,
  type MindSnapshotNode,
} from '@maxelle/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { dayKey, dayName, listTime } from '../logic/views';
import { useCloud, useServices, useWorkspace } from '../services/context';
import { Button, Empty, Field, Line, Notice } from '../ui/controls';
import { MindSphere } from '../ui/mind-sphere';
import { Screen } from '../ui/screen';
import { fromPress, type Origin } from '../ui/origin';
import { Sheet } from '../ui/sheet';
import { T } from '../ui/text';
import { colors, target } from '../ui/theme';
import { useNow } from '../ui/use-now';
import { useRun } from '../ui/use-run';

const level = (strength: number) => Math.max(1, Math.min(5, Math.ceil(strength * 5)));

export default function Mind() {
  const workspace = useWorkspace();
  const { store, cloud: sync } = useServices();
  const cloud = useCloud();
  const router = useRouter();
  const now = useNow();
  const { node } = useLocalSearchParams<{ node?: string }>();
  const { error, run } = useRun();
  const [filter, setFilter] = useState<'all' | MindGroup>('all');
  const [selected, setSelected] = useState(node ?? '');
  const [origin, setOrigin] = useState<Origin>();
  const [bottom, setBottom] = useState(0);
  const [seen, setSeen] = useState(true);
  const mind = latestMind(workspace);

  if (!mind?.nodes.length)
    return (
      <Screen back title="What Maxelle knows">
        {mind ? (
          <Empty
            art="mind"
            title="Nothing learned yet"
            text="This fills as you talk to your agents, save notes and use your tasks and calendar."
          />
        ) : cloud.state === 'on' ? (
          <Empty
            art="mind"
            title="Not here yet"
            text="It comes from your computer after its next sync."
          />
        ) : (
          <Empty
            art="mind"
            title="Learned on your computer"
            text="Turn on syncing to see it on this phone."
          >
            <Button label="Open Settings" onPress={() => router.push('/settings')} />
          </Empty>
        )}
      </Screen>
    );

  const computer = mind.device.name || 'your computer';
  const groups = mindGroups.filter((group) => mind.nodes.some((entry) => entry.group === group));
  const shown = groups.includes(filter as MindGroup) ? filter : 'all';
  const nodes = shown === 'all' ? mind.nodes : mind.nodes.filter((entry) => entry.group === shown);
  const wish = (id: string) =>
    workspace.mindAsks?.find((ask) => ask.device === mind.device.id && ask.request.node === id);
  const chosen = mind.nodes.find((entry) => entry.id === selected);
  const send = (request: MindRequest) =>
    void run(async () => {
      await store.update((next) => askMind(next, mind.device.id, request));
      void sync.now();
    });

  return (
    <Screen back title="What Maxelle knows" onScroll={(y) => setSeen(y < bottom)}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.strip}
        contentContainerStyle={styles.chips}
      >
        {(['all', ...groups] as const).map((group) => {
          const active = group === shown;
          return (
            <Pressable
              key={group}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => setFilter(group)}
              style={[styles.chip, active && styles.active]}
            >
              <T kind="label" style={{ color: active ? colors.inverse : colors.ink }}>
                {group === 'all' ? 'All' : mindGroupNames[group]}
              </T>
            </Pressable>
          );
        })}
      </ScrollView>
      <View onLayout={({ nativeEvent: { layout } }) => setBottom(layout.y + layout.height - 40)}>
        <MindSphere
          nodes={nodes}
          links={mind.links}
          selected={selected}
          seen={seen}
          onSelect={(id) => {
            setOrigin(undefined);
            setSelected(id);
          }}
        />
      </View>
      <T kind="small">
        From {computer}. Updated {listTime(mind.at, now)}.
      </T>
      <Notice text={error} />
      {groups.map((group) => {
        const members = nodes.filter((entry) => entry.group === group);
        return members.length ? (
          <View key={group}>
            <T kind="label" accessibilityRole="header">
              {mindGroupNames[group]}
            </T>
            {members.map((entry, index) => {
              const filled = level(entry.strength);
              const waiting = wish(entry.id) ? `Waiting for ${computer}` : '';
              return (
                <View key={entry.id}>
                  {index ? <Line /> : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={[entry.title, waiting, `strength ${filled} of 5`]
                      .filter(Boolean)
                      .join(', ')}
                    onPress={(event) =>
                      fromPress(event, (from) => {
                        setOrigin(from);
                        setSelected(entry.id);
                      })
                    }
                    style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}
                  >
                    <View style={{ flex: 1 }}>
                      <T kind="item">{entry.title}</T>
                      {waiting ? <T kind="small">{waiting}</T> : null}
                    </View>
                    <View style={styles.meter}>
                      {[1, 2, 3, 4, 5].map((i) => (
                        <View key={i} style={[styles.pixel, i <= filled && styles.on]} />
                      ))}
                    </View>
                  </Pressable>
                </View>
              );
            })}
          </View>
        ) : null;
      })}
      {chosen ? (
        <Details
          key={chosen.id}
          node={chosen}
          computer={computer}
          asked={wish(chosen.id)?.request}
          origin={origin}
          onClose={() => setSelected('')}
          onSend={send}
          onWithdraw={() =>
            void run(async () => {
              const ask = wish(chosen.id);
              if (!ask) return;
              await store.update((next) => dropMindAsk(next, ask.id));
              void sync.now();
            })
          }
        />
      ) : null}
    </Screen>
  );
}

function Details({
  node,
  computer,
  asked,
  origin,
  onClose,
  onSend,
  onWithdraw,
}: {
  node: MindSnapshotNode;
  computer: string;
  asked: MindRequest | undefined;
  origin: Origin | undefined;
  onClose: () => void;
  onSend: (request: MindRequest) => void;
  onWithdraw: () => void;
}) {
  const [page, setPage] = useState<'about' | 'correct' | 'forget'>('about');
  const [text, setText] = useState(node.correct ?? '');
  const { source, count, since } = node.evidence;
  const send = (request: MindRequest) => {
    onSend(request);
    setPage('about');
  };
  const fact = (term: string, value: string) => (
    <View>
      <T kind="small">{term}</T>
      <T>{value}</T>
    </View>
  );

  return (
    <Sheet origin={origin} onClose={onClose}>
      {page === 'about' ? (
        <>
          <T kind="small">{mindGroupNames[node.group]}</T>
          <T kind="heading" accessibilityRole="header">
            {node.title}
          </T>
          <T>{node.detail}</T>
          <View style={styles.facts}>
            {fact('From', count > 1 ? `${source}, ${count} times` : source)}
            {since
              ? fact('Since', dayName(dayKey(new Date(since)), { day: 'numeric', month: 'long' }))
              : null}
            {fact('How it helps', node.use)}
          </View>
          {asked ? (
            <>
              <T kind="item" accessibilityLiveRegion="polite">
                Waiting for {computer}
              </T>
              <T kind="note">
                {asked.kind === 'correct' ? `New wording: ${asked.text}` : 'It will be forgotten.'}
              </T>
              <Button label="Withdraw" kind="secondary" onPress={onWithdraw} />
            </>
          ) : (
            <>
              {node.correct === undefined ? null : (
                <Button
                  label="Correct"
                  kind="secondary"
                  onPress={() => {
                    setText(node.correct!);
                    setPage('correct');
                  }}
                />
              )}
              {node.forget ? (
                <Button label={node.forget} kind="ghost" onPress={() => setPage('forget')} />
              ) : null}
            </>
          )}
        </>
      ) : page === 'correct' ? (
        <>
          <T kind="heading" accessibilityRole="header">
            Correct
          </T>
          <Field
            label="New wording"
            value={text}
            onChangeText={setText}
            multiline
            maxLength={mindSnapshotLimits.correct}
          />
          <Button
            label="Save"
            disabled={!text.trim() || text === node.correct}
            onPress={() => send({ kind: 'correct', node: node.id, text })}
          />
          <Button label="Cancel" kind="ghost" onPress={() => setPage('about')} />
        </>
      ) : (
        <>
          <T kind="heading" accessibilityRole="header">
            {node.forget}?
          </T>
          <T kind="note">
            {node.title}. {computer} does this after its next sync.
          </T>
          <Button label={node.forget!} onPress={() => send({ kind: 'forget', node: node.id })} />
          <Button label="Keep it" kind="secondary" onPress={() => setPage('about')} />
        </>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  // Out to the edges of the screen, so a chip can scroll off it.
  strip: { flexGrow: 0, marginHorizontal: -20 },
  chips: { gap: 8, paddingHorizontal: 20 },
  chip: {
    minHeight: target,
    paddingHorizontal: 16,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.edge,
    justifyContent: 'center',
  },
  active: { backgroundColor: colors.solid },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingVertical: 8 },
  meter: { flexDirection: 'row', gap: 2 },
  pixel: { width: 5, height: 5, backgroundColor: 'rgba(255, 255, 255, 0.16)' },
  on: { backgroundColor: colors.solid },
  facts: { gap: 10, marginVertical: 10 },
});
