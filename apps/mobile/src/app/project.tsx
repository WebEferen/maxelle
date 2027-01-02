import { eventText } from '@maxelle/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useCloud, useServices, useWorkspace } from '../services/context';
import { openConversation, projectPage } from '../logic/projects';
import { Button, Card, Line, Notice, Row } from '../ui/controls';
import { Icon } from '../ui/icon';
import { fromPress, type Origin } from '../ui/origin';
import { Face } from '../ui/portrait';
import { Screen } from '../ui/screen';
import { Sheet, useSheet } from '../ui/sheet';
import { T } from '../ui/text';
import { colors } from '../ui/theme';
import { useNow } from '../ui/use-now';
import { useRun } from '../ui/use-run';

type Chosen = { origin?: Origin | undefined } & (
  | { kind: 'item'; title: string; about: string }
  | { kind: 'workflow'; id: string }
);

export default function ProjectScreen() {
  const { id = '' } = useLocalSearchParams<{ id?: string }>();
  const workspace = useWorkspace();
  const { store, askWorkflow } = useServices();
  const synced = useCloud().state === 'on';
  const router = useRouter();
  const now = useNow();
  const { error, run } = useRun();
  const [chosen, setChosen] = useState<Chosen>();
  const sheet = useSheet(() => setChosen(undefined));
  const page = projectPage(workspace, id, now);

  if (!page)
    return (
      <Screen back title="Gone">
        <Notice text="This project is not here any more." />
      </Screen>
    );

  const { project, share, computer } = page;
  const open = (title?: string, about?: string) =>
    void run(async () => {
      let roomId = '';
      await store.update((current) => {
        const opened = openConversation(current, project.id, title);
        roomId = opened.roomId;
        return opened.workspace;
      });
      router.push({ pathname: '/chat/[id]', params: { id: roomId, ...(about ? { about } : {}) } });
    });
  const start = (workflowId: string, event: string) => {
    setChosen(undefined);
    void run(() => askWorkflow(workflowId, event));
  };
  const items = share
    ? [
        {
          heading: 'Issues',
          rows: share.issues.map(({ number, title, labels }) => ({
            title: `#${number} ${title}`,
            note: labels.join(', '),
            about: `issue:${number}`,
          })),
        },
        {
          heading: 'Pull requests',
          rows: share.pulls.map(({ number, title, draft }) => ({
            title: `#${number} ${title}`,
            note: draft ? 'Draft' : '',
            about: `pull:${number}`,
          })),
        },
      ]
    : [];
  const picked =
    chosen?.kind === 'workflow'
      ? page.workflows.find((workflow) => workflow.id === chosen.id)
      : undefined;

  return (
    <Screen back title={project.name}>
      {share ? (
        <T kind="small">{`Work runs on ${computer}.`}</T>
      ) : (
        <T kind="note">
          Work from your phone is off. On your computer, open the project in Code, menu, "Work from
          your phone".
        </T>
      )}
      {share && !synced ? (
        <Card>
          <Row title="Syncing is off" hint="Turn it on, so your computer gets what you start." />
          <Button label="Open Settings" kind="secondary" onPress={() => router.push('/settings')} />
        </Card>
      ) : null}
      {share ? <Button label="New conversation" onPress={() => open()} /> : null}
      <Notice text={error} />
      {page.waiting.length ? (
        <Section title="Waits for you">
          {page.waiting.map((entry, index) => (
            <View key={entry.key}>
              {index ? <Line /> : null}
              <View accessible style={styles.block}>
                <T kind="item">{entry.title}</T>
                <T kind="small">{entry.event}</T>
                <T kind="note">{entry.question}</T>
                <T kind="small">{`Answer it on ${entry.computer}`}</T>
              </View>
            </View>
          ))}
        </Section>
      ) : null}
      {page.conversations.length ? (
        <Section title="Conversations">
          {page.conversations.map((room, index) => (
            <View key={room.id}>
              {index ? <Line /> : null}
              <Entry
                label={[room.title, room.unread ? 'unread' : '', room.when, room.preview]
                  .filter(Boolean)
                  .join(', ')}
                onPress={() => router.push({ pathname: '/chat/[id]', params: { id: room.id } })}
              >
                <Face
                  agent={workspace.agents.find((agent) => agent.id === room.agentId)}
                  size={40}
                />
                <View style={{ flex: 1 }}>
                  <T kind="item">{room.title}</T>
                  <T kind="small" numberOfLines={1}>
                    {room.preview}
                  </T>
                </View>
                <T kind="small">{room.when}</T>
                {room.unread ? <View style={styles.dot} /> : null}
              </Entry>
            </View>
          ))}
        </Section>
      ) : null}
      {page.workflows.length ? (
        <Section title="Workflows">
          {page.workflows.map((workflow, index) => (
            <View key={workflow.id}>
              {index ? <Line /> : null}
              <View style={styles.row}>
                <View style={{ flex: 1 }}>
                  <T kind="item">{workflow.title}</T>
                  <T kind="small">{workflow.last}</T>
                  {workflow.asked ? (
                    <T kind="small" accessibilityLiveRegion="polite">
                      {`Waiting for ${computer}`}
                    </T>
                  ) : null}
                </View>
                {share ? (
                  <Button
                    label="Run"
                    name={`Run ${workflow.title}`}
                    kind="secondary"
                    disabled={workflow.asked}
                    onPress={(event) => {
                      if (workflow.byHand) start(workflow.id, 'hand');
                      else
                        fromPress(event, (origin) =>
                          setChosen({ kind: 'workflow', id: workflow.id, origin }),
                        );
                    }}
                  />
                ) : null}
              </View>
            </View>
          ))}
        </Section>
      ) : null}
      {items.map(({ heading, rows }) =>
        rows.length ? (
          <Section key={heading} title={heading}>
            {rows.map((item, index) => (
              <View key={item.title}>
                {index ? <Line /> : null}
                <Entry
                  label={[item.title, item.note].filter(Boolean).join(', ')}
                  onPress={(event) =>
                    fromPress(event, (origin) =>
                      setChosen({ kind: 'item', title: item.title, about: item.about, origin }),
                    )
                  }
                >
                  <View style={{ flex: 1 }}>
                    <T kind="item">{item.title}</T>
                    {item.note ? <T kind="small">{item.note}</T> : null}
                  </View>
                  <Icon name="right" size={16} color={colors.dim} />
                </Entry>
              </View>
            ))}
          </Section>
        ) : null,
      )}
      {chosen?.kind === 'item' ? (
        <Sheet ref={sheet.ref} origin={chosen.origin} onClose={() => setChosen(undefined)}>
          <T kind="heading" accessibilityRole="header">
            {chosen.title}
          </T>
          <T kind="note">You can change the message before you send it.</T>
          <Button
            label="Give it to an agent"
            style={{ marginTop: 12 }}
            onPress={() => {
              setChosen(undefined);
              open(chosen.title, chosen.about);
            }}
          />
          <Button label="Cancel" kind="secondary" onPress={sheet.close} />
        </Sheet>
      ) : null}
      {picked && chosen ? (
        <Sheet ref={sheet.ref} origin={chosen.origin} onClose={() => setChosen(undefined)}>
          <T kind="heading" accessibilityRole="header">
            {`Run ${picked.title} on`}
          </T>
          {picked.examples.length ? null : <T kind="note">Nothing to run it on right now.</T>}
          {picked.examples.map((event) => (
            <Button
              key={event.key}
              label={eventText(event)}
              kind="secondary"
              onPress={() => start(picked.id, event.key)}
            />
          ))}
          <Button label="Cancel" kind="ghost" onPress={sheet.close} />
        </Sheet>
      ) : null}
    </Screen>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View>
      <T kind="label" accessibilityRole="header">
        {title}
      </T>
      {children}
    </View>
  );
}

function Entry({
  label,
  onPress,
  children,
}: {
  label: string;
  onPress: Parameters<typeof Button>[0]['onPress'];
  children: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}
    >
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingVertical: 12 },
  block: { gap: 2, paddingVertical: 12 },
  dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.ink },
});
