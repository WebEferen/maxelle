import {
  changeLines,
  type EventOffer,
  type Message,
  type MessageAct,
  type MessageControl,
  type TaskQuestion,
} from '@maxelle/core';
import { StyleSheet, View } from 'react-native';
import {
  actAnswers,
  cardHint,
  cardTitle,
  controlAbout,
  controlAnswers,
  controlTitle,
  questionAnswers,
  xCounts,
} from '../logic/cards';
import { Answers } from './answers';
import { Card, Line } from './controls';
import { Icon } from './icon';
import { Markdown } from './markdown';
import { T } from './text';

const time = (at: Date) => at.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' });
function when({ start, end }: EventOffer): string {
  const [from, to] = [new Date(start), new Date(end)];
  const day = from.toLocaleDateString('en', { weekday: 'long', day: 'numeric', month: 'long' });
  const last =
    from.toDateString() === to.toDateString()
      ? time(to)
      : to.toLocaleDateString('en', { day: 'numeric', month: 'long' }) + ', ' + time(to);
  return `${day}, ${time(from)} to ${last}`;
}

function outcome({ state, verb, error, offer }: MessageAct): string {
  if (state === 'working') return 'Started on your computer.';
  if (state === 'declined') return 'You decided not to use this.';
  if (state === 'failed')
    return `${error ?? 'It did not work.'} Check in ${offer.serviceName}, then try again on your computer.`;
  if (verb === 'change') return 'Done.';
  if (verb === 'x-post') return 'Approved on your computer.';
  if (verb === 'event') return 'Added to your calendar.';
  return verb === 'mail-send' ? 'Sent.' : 'Saved as a draft.';
}

function Detail({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <View accessible accessibilityLabel={`${label}: ${value}`} style={styles.detail}>
      <T kind="small" style={styles.name}>
        {label}
      </T>
      <T style={{ flex: 1 }}>{value}</T>
    </View>
  );
}

/** A mail, an event, a change or a post an agent prepared, whole, and its answer. */
export function ActCard({ roomId, message }: { roomId: string; message: Message }) {
  const act = message.act!;
  const { offer, question, state } = act;
  if (state === 'declined') return <T kind="note">You decided not to use this.</T>;
  const hint = state === 'asked' && !question ? cardHint(offer) : '';
  return (
    <Card>
      <View style={styles.head}>
        <Icon
          name={
            ({ mail: 'mail', event: 'calendar', change: 'edit', x: 'edit' } as const)[offer.kind]
          }
          size={19}
        />
        <T kind="item" accessibilityRole="header" style={{ flex: 1 }}>
          {cardTitle(offer)}
        </T>
        <T kind="small">{offer.kind === 'x' ? '@' + offer.account : offer.serviceName}</T>
      </View>
      {offer.kind === 'mail' ? (
        <>
          <Detail label="To" value={offer.to.join(', ') || 'Nobody yet'} />
          <Detail label="Cc" value={offer.cc.join(', ')} />
          <Detail label="Subject" value={offer.subject || 'No subject'} />
          <T selectable style={styles.text}>
            {offer.body}
          </T>
        </>
      ) : offer.kind === 'x' ? (
        <>
          {xCounts(offer).map((count, index) => (
            <View key={index}>
              <T selectable style={styles.text}>
                {offer.parts[index]}
              </T>
              {count ? <T kind="small">{count}</T> : null}
            </View>
          ))}
          <Detail label="Pictures" value={offer.pictures.map(({ name }) => name).join(', ')} />
          {offer.action === 'reply' ? (
            <T kind="small">X accepts it only when that author mentioned or quoted you.</T>
          ) : null}
        </>
      ) : offer.kind === 'change' ? (
        changeLines(offer).map(({ label, value }) => (
          <Detail key={label} label={label} value={value} />
        ))
      ) : (
        <>
          <Detail label="When" value={when(offer)} />
          <Detail label="Where" value={offer.place} />
          <Detail label="Guests" value={offer.guests.join(', ')} />
          <Detail label="Notes" value={offer.about} />
        </>
      )}
      <View style={styles.foot}>
        <Line />
      </View>
      {state !== 'asked' ? (
        <T kind="note" accessibilityLiveRegion="polite">
          {outcome(act)}
        </T>
      ) : (
        <View style={{ gap: 8 }}>
          {question ? (
            <>
              <T kind="item">{question.title || offer.serviceName + ' asks you to confirm.'}</T>
              <Markdown text={question.text} />
            </>
          ) : null}
          {hint ? <T kind="small">{hint}</T> : null}
          <Answers roomId={roomId} id={message.id} answers={actAnswers(act)} />
        </View>
      )}
    </Card>
  );
}

/** A task an agent wants to carry out on the computer. */
export function ControlCard({
  roomId,
  message,
  control,
  agent,
}: {
  roomId: string;
  message: Message;
  control: MessageControl;
  agent: string;
}) {
  if (control.state === 'declined') return <T kind="note">You decided not to start this.</T>;
  if (control.state !== 'asked') return null;
  return (
    <Card>
      <View style={styles.head}>
        <Icon name={control.target} size={19} />
        <T kind="item" accessibilityRole="header" style={{ flex: 1 }}>
          {controlTitle(agent, control)}
        </T>
      </View>
      <T selectable>{control.task}</T>
      <T kind="small" style={styles.text}>
        {controlAbout}
      </T>
      <View style={styles.foot}>
        <Line />
      </View>
      <Answers roomId={roomId} id={message.id} answers={controlAnswers} />
    </Card>
  );
}

/** What a task running on a computer stopped to ask. */
export function QuestionCard({ question, agent }: { question: TaskQuestion; agent: string }) {
  return (
    <Card>
      <View style={styles.head}>
        <Icon name="key" size={19} />
        <T kind="item" accessibilityRole="header" style={{ flex: 1 }}>
          {question.title}
        </T>
        <T kind="small">{agent}</T>
      </View>
      <T selectable>{question.text}</T>
      <View style={styles.foot}>
        <Line />
      </View>
      <Answers
        roomId={question.roomId}
        id={question.id}
        computer={question.by}
        answers={questionAnswers(question)}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8 },
  detail: { flexDirection: 'row', alignItems: 'baseline', gap: 10, paddingVertical: 2 },
  name: { width: 56 },
  text: { marginTop: 8 },
  foot: { marginTop: 12, marginBottom: 10 },
});
