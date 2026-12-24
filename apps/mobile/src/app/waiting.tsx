import { openQuestions, waitingCards } from '@maxelle/core';
import { useRouter } from 'expo-router';
import { Pressable, View } from 'react-native';
import { usePhone, useWorkspace } from '../services/context';
import { ActCard, ControlCard, QuestionCard } from '../ui/act-card';
import { Button, Empty } from '../ui/controls';
import { Screen } from '../ui/screen';
import { T } from '../ui/text';

/** Every card that waits for the person, wherever it was made. */
export default function Waiting() {
  const workspace = useWorkspace();
  const { approvers } = usePhone();
  const router = useRouter();
  const cards = waitingCards(workspace);
  const questions = openQuestions(workspace);
  const name = (agentId: string) =>
    workspace.agents.find(({ id }) => id === agentId)?.name ?? 'This agent';
  const from = (roomId: string, title: string) => (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`Open ${title}`}
      onPress={() => router.push(`/chat/${roomId}`)}
      style={{ minHeight: 44, justifyContent: 'flex-end' }}
    >
      <T kind="label" numberOfLines={1}>
        {title}
      </T>
    </Pressable>
  );
  return (
    <Screen back title="Waiting for you">
      {!cards.length && !questions.length ? (
        <Empty art="calm" title="Nothing waits" text="What needs your yes shows up here." />
      ) : !approvers.length ? (
        <View style={{ gap: 8 }}>
          <T kind="note">
            To answer from here, add this phone on your computer under Approve from your phone.
          </T>
          <Button label="Open Settings" kind="secondary" onPress={() => router.push('/settings')} />
        </View>
      ) : null}
      {questions.map((question) => (
        <View key={question.id} style={{ gap: 6 }}>
          {from(
            question.roomId,
            workspace.rooms.find(({ id }) => id === question.roomId)?.title ?? '',
          )}
          <QuestionCard question={question} agent={name(question.agentId)} />
        </View>
      ))}
      {cards.map(({ roomId, title, message }) => (
        <View key={message.id} style={{ gap: 6 }}>
          {from(roomId, title)}
          {message.act?.state === 'asked' ? (
            <ActCard roomId={roomId} message={message} />
          ) : (
            <ControlCard
              roomId={roomId}
              message={message}
              control={message.control!}
              agent={name(message.agentId)}
            />
          )}
        </View>
      ))}
    </Screen>
  );
}
