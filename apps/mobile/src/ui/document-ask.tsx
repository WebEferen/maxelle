import type { Agent, Message } from '@maxelle/core';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useCloud, useServices } from '../services/context';
import { Chip } from './chip';
import { Button, Field, Notice } from './controls';
import { Shimmer } from './shimmer';
import { T } from './text';
import { useRun } from './use-run';

const states = {
  waiting: 'Waiting for your computer. It answers when Maxelle is open there.',
  cloud: 'Waiting for your computer, or for Maxelle in the cloud.',
  working: 'Your computer is working on it.',
  failed: 'The change was not made.',
};

/** Asks an agent on the computer to change the document, and says how far it is. */
export function DocumentAsk({
  document,
  agents,
  preferred,
  asked,
}: {
  document: { id: string; title: string; roomId?: string | undefined };
  agents: readonly Agent[];
  /** The agent that last wrote it. */
  preferred: string;
  /** The last request about this document that is not done. */
  asked: { roomId: string; message: Message } | undefined;
}) {
  const { askToChange } = useServices();
  const { work } = useCloud();
  const router = useRouter();
  const { error, run } = useRun();
  const [sending, setSending] = useState(false);
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState('');
  const agent =
    agents.find(({ id }) => id === chosen) ??
    agents.find(({ id }) => id === preferred) ??
    agents[0];
  const ask = asked?.message.ask;
  if (!agent) return null;
  return (
    <View style={{ gap: 10 }}>
      <T kind="heading" accessibilityRole="header">
        Ask for a change
      </T>
      {agents.length > 1 ? (
        <View accessibilityRole="tablist" style={styles.agents}>
          {agents.map(({ id, name }) => (
            <Chip key={id} label={name} selected={id === agent.id} onPress={() => setChosen(id)} />
          ))}
        </View>
      ) : null}
      <Field
        label={`What should ${agent.name} change?`}
        hideLabel
        placeholder={`What should ${agent.name} change?`}
        value={text}
        onChangeText={setText}
        multiline
      />
      <Button
        label={work?.on ? 'Send' : 'Send to my computer'}
        disabled={sending || !text.trim() || ask?.state === 'waiting' || ask?.state === 'working'}
        onPress={() => {
          setSending(true);
          void run(async () => {
            await askToChange(document, agent.id, text.trim());
            setText('');
          }).finally(() => setSending(false));
        }}
      />
      {asked && ask ? (
        <View style={{ gap: 8 }}>
          <T kind="note" accessibilityLiveRegion="polite">
            {ask.error
              ? `${states.failed} ${ask.error}`
              : states[ask.state === 'waiting' && work?.on ? 'cloud' : ask.state]}
          </T>
          {ask.state === 'working' ? <Shimmer label="Working" lines={2} /> : null}
          <Button
            label="Open the chat"
            kind="ghost"
            onPress={() => router.push(`/chat/${asked.roomId}`)}
          />
        </View>
      ) : null}
      <Notice text={error} />
    </View>
  );
}

const styles = StyleSheet.create({ agents: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 } });
