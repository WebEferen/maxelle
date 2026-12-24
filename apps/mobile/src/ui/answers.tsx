import type { Message } from '@maxelle/core';
import { decisionFor } from '@maxelle/core';
import { View } from 'react-native';
import type { CardAnswer } from '../logic/cards';
import { usePhone, useServices, useWorkspace } from '../services/context';
import { Button, Notice } from './controls';
import { T } from './text';
import { useRun } from './use-run';

/** The buttons of a waiting card, or what became of the answer given here. */
export function Answers({
  roomId,
  message,
  answers,
}: {
  roomId: string;
  message: Message;
  answers: CardAnswer[];
}) {
  const workspace = useWorkspace();
  const { decide, takeBack } = useServices();
  const { approvers } = usePhone();
  const { error, run } = useRun();
  const decision = decisionFor(workspace, message.id);
  if (!approvers.length)
    return (
      <T kind="note" accessibilityLiveRegion="polite">
        Waits for your answer on your computer.
      </T>
    );
  if (decision?.state === 'waiting' || decision?.state === 'claimed')
    return (
      <View style={{ gap: 8, alignItems: 'flex-start' }}>
        <T kind="note" accessibilityLiveRegion="polite">
          {decision.state === 'waiting'
            ? 'Waits for your computer. Keep Maxelle open there.'
            : `${decision.by?.name ?? 'Your computer'} is carrying it out.`}
        </T>
        {decision.state === 'waiting' ? (
          <Button
            label="Take back"
            kind="secondary"
            onPress={() => void run(() => takeBack(decision.id))}
          />
        ) : null}
        <Notice text={error} />
      </View>
    );
  return (
    <View style={{ gap: 8 }}>
      <Notice text={decision?.state === 'refused' ? (decision.reason ?? '') : error} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {answers.map(({ answer, label, kind }) => (
          <Button
            key={answer}
            label={label}
            kind={kind}
            onPress={() => void run(() => decide(roomId, message.id, answer))}
          />
        ))}
      </View>
    </View>
  );
}
