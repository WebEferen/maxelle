import { flowLines, newId, removeAutomation, saveAutomation, type Workspace } from '@maxelle/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useServices, useWorkspace } from '../services/context';
import { weekDayName, weekDays } from '../logic/views';
import { Button, Field, Notice } from '../ui/controls';
import { Screen } from '../ui/screen';
import { fromPress, type Origin } from '../ui/origin';
import { Sheet, useSheet } from '../ui/sheet';
import { T } from '../ui/text';
import { colors, target } from '../ui/theme';
import { useRun } from '../ui/use-run';

const webChoices = [
  { id: 'no', label: 'Not needed' },
  { id: 'search', label: 'Search' },
  { id: 'browser', label: 'Browser' },
] as const;
type Web = (typeof webChoices)[number]['id'];

export default function AutomationForm() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const workspace = useWorkspace();
  const { store } = useServices();
  const router = useRouter();
  const { error, run } = useRun();
  const item = workspace.automations?.find((entry) => entry.id === id);
  const [title, setTitle] = useState(item?.title ?? '');
  const [instruction, setInstruction] = useState(item?.instruction ?? '');
  const [agentId, setAgentId] = useState(item?.agentId ?? workspace.agents[0]?.id ?? '');
  const [days, setDays] = useState<number[]>(item?.days ?? [1, 2, 3, 4, 5]);
  const [time, setTime] = useState(item?.time ?? '08:00');
  const [web, setWeb] = useState<Web>(item?.browser ? 'browser' : item?.web ? 'search' : 'no');
  const [removing, setRemoving] = useState<{ origin?: Origin | undefined }>();
  const sheet = useSheet(() => setRemoving(undefined));

  const finish = (change: (current: Workspace) => Workspace) =>
    void run(async () => {
      await store.update(change);
      if (router.canGoBack()) router.back();
      else router.replace('/automations');
    });

  if (id && !item)
    return (
      <Screen back title="Gone">
        <Notice text="This automation no longer exists." />
      </Screen>
    );

  return (
    <Screen back title={item ? 'Automation' : 'New automation'}>
      <Field
        label="Name"
        value={title}
        onChangeText={setTitle}
        maxLength={80}
        placeholder="Morning plan"
      />
      {item?.flow ? (
        <View style={{ gap: 6 }}>
          <T kind="small">Blocks. Change them on your computer.</T>
          <View role="list" accessibilityLabel="Blocks" style={{ gap: 6 }}>
            {flowLines(item.flow, { agents: workspace.agents }).map((line) => (
              <View key={line.id} role="listitem" style={{ paddingLeft: line.depth * 14 }}>
                <T kind="note">
                  {`${line.number}. ${line.branch ? (line.branch === 'yes' ? 'Yes: ' : 'No: ') : ''}${line.text}`}
                </T>
              </View>
            ))}
          </View>
        </View>
      ) : (
        <>
          <Field
            label="What should they do?"
            value={instruction}
            onChangeText={setInstruction}
            maxLength={4000}
            multiline
            placeholder="Help me plan today."
          />
          <Choices label="Agent">
            {workspace.agents.map((agent) => (
              <Choice
                key={agent.id}
                label={agent.name}
                chosen={agentId === agent.id}
                onPress={() => setAgentId(agent.id)}
              />
            ))}
          </Choices>
        </>
      )}
      {item?.flow && !item.days.length ? (
        <T kind="small">It runs only when you run it on your computer.</T>
      ) : null}
      <Choices label="Days">
        {weekDays.map((day) => {
          const chosen = days.includes(day);
          return (
            <Choice
              key={day}
              many
              label={weekDayName(day)}
              name={weekDayName(day, 'long')}
              chosen={chosen}
              onPress={() =>
                setDays(chosen ? days.filter((entry) => entry !== day) : [...days, day])
              }
            />
          );
        })}
      </Choices>
      <Field
        label="Time (HH:MM)"
        value={time}
        onChangeText={setTime}
        keyboardType="numbers-and-punctuation"
        maxLength={5}
      />
      {item?.flow ? null : (
        <Choices label="Anything from the web?">
          {webChoices.map((choice) => (
            <Choice
              key={choice.id}
              label={choice.label}
              chosen={web === choice.id}
              onPress={() => setWeb(choice.id)}
            />
          ))}
        </Choices>
      )}
      <T kind="small">
        {item?.runsOn
          ? `Runs on ${item.runsOn.name}, by its clock. You can move it on another computer.`
          : 'Your computer takes it over at the next sync and runs it by its own clock.'}
      </T>
      <Notice text={error} />
      <Button
        label="Save"
        disabled={!title.trim() || !instruction.trim()}
        onPress={() =>
          finish((current) =>
            saveAutomation(current, {
              id: item?.id ?? newId(),
              title,
              instruction,
              agentId,
              days,
              time: time.trim().padStart(5, '0'),
              web: web !== 'no',
              browser: web === 'browser',
            }),
          )
        }
      />
      {item ? (
        <Button
          label="Delete"
          kind="ghost"
          onPress={(event) => fromPress(event, (origin) => setRemoving({ origin }))}
        />
      ) : null}
      {item && removing ? (
        <Sheet ref={sheet.ref} origin={removing.origin} onClose={() => setRemoving(undefined)}>
          <T kind="heading" accessibilityRole="header">
            Delete {item.title}?
          </T>
          <T kind="note">It stops on every device. Its conversation stays.</T>
          <Button
            label="Delete automation"
            style={{ marginTop: 12 }}
            onPress={() => {
              setRemoving(undefined);
              finish((current) => removeAutomation(current, item.id));
            }}
          />
          <Button label="Keep it" kind="secondary" onPress={sheet.close} />
        </Sheet>
      ) : null}
    </Screen>
  );
}

function Choices({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <T kind="small">{label}</T>
      <View accessibilityLabel={label} style={styles.choices}>
        {children}
      </View>
    </View>
  );
}

function Choice({
  label,
  name = label,
  chosen,
  many = false,
  onPress,
}: {
  label: string;
  name?: string;
  chosen: boolean;
  /** Several can be chosen together. */
  many?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole={many ? 'checkbox' : 'radio'}
      accessibilityLabel={name}
      accessibilityState={{ checked: chosen }}
      aria-checked={chosen}
      onPress={onPress}
      style={({ pressed }) => [
        styles.choice,
        chosen && styles.chosen,
        pressed && { opacity: 0.75 },
      ]}
    >
      <T kind="label" style={{ color: chosen ? colors.inverse : colors.ink }}>
        {label}
      </T>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  choice: {
    minHeight: target,
    minWidth: target,
    paddingHorizontal: 14,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.edge,
    backgroundColor: colors.raised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chosen: { backgroundColor: colors.solid, borderColor: colors.solid },
});
