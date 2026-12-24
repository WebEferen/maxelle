import { decisionFor, type Device } from '@maxelle/core';
import { View } from 'react-native';
import type { CardAnswer } from '../logic/cards';
import { usePhone, useServices, useWorkspace } from '../services/context';
import { Button, Notice } from './controls';
import { T } from './text';
import { useRun } from './use-run';

/** The buttons of a waiting card, or what became of the answer given here. */
export function Answers({
  roomId,
  id,
  answers,
  computer,
}: {
  roomId: string;
  /** Of the message with the card, or of the question. */
  id: string;
  answers: CardAnswer[];
  /** The only one that can take this answer, when there is one. */
  computer?: Device;
}) {
  const workspace = useWorkspace();
  const { decide, takeBack } = useServices();
  const { approvers } = usePhone();
  const { error, run } = useRun();
  const decision = decisionFor(workspace, id);
  if (!approvers.some((approver) => !computer || approver.id === computer.id))
    return (
      <T kind="note" accessibilityLiveRegion="polite">
        Waits for your answer on {computer?.name ?? 'your computer'}.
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
            onPress={() => void run(() => decide(roomId, id, answer))}
          />
        ))}
      </View>
    </View>
  );
}
