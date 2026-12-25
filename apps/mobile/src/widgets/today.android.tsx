import { Column, Image, Row, Text } from '@expo/ui/jetpack-compose';
import {
  background,
  cornerRadius,
  fillMaxSize,
  fillMaxWidth,
  openURL,
  padding,
  paddingAll,
  size,
} from '@expo/ui/jetpack-compose/modifiers';
import { createWidget } from 'expo-widgets';
import type { GlanceRow, TodayProps } from '../logic/glance';

/** Runs alone inside the widget: everything it uses has to be declared in it. */
function Today(props: TodayProps) {
  'widget';
  const ink = '#f5f5f5';
  const muted = '#b6b6b6';
  const events = props.events || [];
  const tasks = props.tasks || [];
  const next = events[0];
  const waiting = props.waiting || 0;
  const empty =
    !events.length && !tasks.length && !waiting && !props.moreEvents && !props.moreTasks;
  const picture = (name: string, side: number) =>
    props.art ? (
      <Image
        source={{ uri: props.art + name + '.png' }}
        contentDescription={null}
        modifiers={[size(side, side)]}
      />
    ) : null;
  const line = (row: GlanceRow, kind: string) => (
    <Row key={row.id} modifiers={[fillMaxWidth(), padding(0, 4, 0, 4), openURL(row.url)]}>
      <Text color={ink} maxLines={1} style={{ fontSize: 14 }}>
        {(row.time ? row.time + '  ' : '') + (row.title || kind)}
      </Text>
    </Row>
  );
  const root = [
    fillMaxSize(),
    background('#1b1b1b'),
    cornerRadius(24),
    paddingAll(16),
    openURL('maxelle:///plan'),
  ];

  if (props.old || empty)
    return (
      <Column horizontalAlignment="center" verticalArrangement="center" modifiers={root}>
        {picture('maxelle', 56)}
        <Text color={muted} style={{ fontSize: 14 }}>
          {props.old ? "Open Maxelle for today's plan." : 'Nothing planned. Enjoy it.'}
        </Text>
      </Column>
    );

  return (
    <Column modifiers={root}>
      {next ? (
        <Column modifiers={[fillMaxWidth(), openURL(next.url)]}>
          <Text color={ink} maxLines={1} style={{ fontSize: 24, fontWeight: 'bold' }}>
            {next.time}
          </Text>
          <Text color={ink} maxLines={1} style={{ fontSize: 15 }}>
            {next.title || 'Event'}
          </Text>
        </Column>
      ) : null}
      {/* A short widget cuts the bottom off, so what waits comes first. */}
      {waiting ? (
        <Row modifiers={[fillMaxWidth(), padding(0, 8, 0, 0), openURL('maxelle:///waiting')]}>
          <Text color={ink} maxLines={1} style={{ fontSize: 13, fontWeight: 'bold' }}>
            {props.waitingLine}
          </Text>
        </Row>
      ) : null}
      {events.slice(1).map((event) => line(event, 'Event'))}
      {tasks.map((task) => line(task, 'Task'))}
      {(props.moreEvents || 0) + (props.moreTasks || 0) > 0 ? (
        <Text color={muted} style={{ fontSize: 12 }}>
          {props.moreEvents + props.moreTasks + ' more'}
        </Text>
      ) : null}
      {props.done ? (
        <Row verticalAlignment="center" modifiers={[fillMaxWidth(), padding(0, 8, 0, 0)]}>
          {picture(props.done.shape, 24)}
          <Text color={muted} maxLines={1} style={{ fontSize: 12 }}>
            {'  ' + props.done.line}
          </Text>
        </Row>
      ) : null}
    </Column>
  );
}

export default createWidget<TodayProps>('Today', Today, {
  events: [],
  tasks: [],
  moreEvents: 0,
  moreTasks: 0,
  waiting: 0,
  waitingLine: '',
  old: true,
  canTick: false,
  art: '',
  ticked: [],
});
