import {
  AccessoryWidgetBackground,
  Button,
  HStack,
  Image,
  Link,
  Spacer,
  Text,
  VStack,
  ZStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityHidden,
  accessibilityLabel,
  buttonStyle,
  containerBackground,
  dynamicTypeSize,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  monospacedDigit,
  opacity,
  privacySensitive,
  resizable,
  strikethrough,
  widgetAccentedRenderingMode,
  widgetURL,
} from '@expo/ui/swift-ui/modifiers';
import { createWidget, type WidgetEnvironment } from 'expo-widgets';
import type { GlanceRow, TodayProps } from '../logic/glance';

/** Runs alone inside the widget: everything it uses has to be declared in it. */
function Today(props: TodayProps, environment: WidgetEnvironment) {
  'widget';
  const ink = '#f5f5f5';
  const muted = '#b6b6b6';
  const family = environment.widgetFamily || 'systemMedium';
  const events = props.events || [];
  const tasks = props.tasks || [];
  const ticked = props.ticked || [];
  const next = events[0];
  const waiting = props.waiting || 0;
  const titleOf = (row: GlanceRow, kind: string) => row.title || kind;
  const said = (row: GlanceRow, kind: string) =>
    kind + (row.time ? ' at ' + row.time : '') + (row.title ? ', ' + row.title : '');

  if (family.indexOf('accessory') === 0) {
    const first = next || tasks[0];
    const firstText = first
      ? (first.time ? first.time + ' ' : '') + titleOf(first, next ? 'Event' : 'Task')
      : props.old
        ? 'Open Maxelle'
        : 'Nothing planned';
    const url = waiting ? 'maxelle:///waiting' : first ? first.url : 'maxelle:///';
    const around = [containerBackground('#00000000', 'widget'), widgetURL(url)];
    // iOS hides these on a locked phone when the person has set it so. Times stay.
    const secret = privacySensitive(!!(first && first.title));
    if (family === 'accessoryInline')
      return (
        <Text modifiers={[...around, secret]}>
          {waiting ? firstText + ' · ' + waiting + (waiting === 1 ? ' waits' : ' wait') : firstText}
        </Text>
      );
    if (family === 'accessoryCircular')
      return (
        <ZStack
          modifiers={[
            ...around,
            accessibilityLabel(
              waiting
                ? props.waitingLine
                : first && first.time
                  ? 'Next at ' + first.time
                  : 'Nothing next',
            ),
          ]}
        >
          <AccessoryWidgetBackground />
          <VStack>
            <Text modifiers={[font({ textStyle: 'title3', weight: 'semibold' }), lineLimit(1)]}>
              {waiting ? String(waiting) : first && first.time ? first.time : '0'}
            </Text>
            <Text modifiers={[font({ textStyle: 'caption2' }), lineLimit(1)]}>
              {waiting === 1 ? 'waits' : waiting || !first ? 'wait' : 'next'}
            </Text>
          </VStack>
        </ZStack>
      );
    return (
      <VStack alignment="leading" modifiers={[...around, dynamicTypeSize({ max: 'xLarge' })]}>
        {first ? (
          <HStack spacing={4} modifiers={[font({ textStyle: 'headline' }), lineLimit(1)]}>
            {first.time ? <Text>{first.time}</Text> : null}
            <Text modifiers={[secret]}>{titleOf(first, next ? 'Event' : 'Task')}</Text>
          </HStack>
        ) : (
          <Text modifiers={[font({ textStyle: 'headline' }), lineLimit(1)]}>{firstText}</Text>
        )}
        <Text
          modifiers={[
            font({ textStyle: 'subheadline' }),
            lineLimit(2),
            privacySensitive(!waiting && !!(next && tasks[0] && tasks[0].title)),
          ]}
        >
          {waiting
            ? props.waitingLine
            : tasks.length && next
              ? titleOf(tasks[0]!, 'Task')
              : 'Nothing waits'}
        </Text>
      </VStack>
    );
  }

  const small = family === 'systemSmall';
  const large = family === 'systemLarge';
  const empty =
    !events.length && !tasks.length && !waiting && !props.moreEvents && !props.moreTasks;
  const picture = (name: string, size: number) =>
    props.art ? (
      <Image
        uiImage={props.art + name + '.png'}
        modifiers={[
          resizable(),
          widgetAccentedRenderingMode('desaturated'),
          frame({ width: size, height: size }),
          accessibilityHidden(true),
        ]}
      />
    ) : null;
  const tappable = (url: string, label: string, child: React.ReactElement) =>
    small ? (
      child
    ) : (
      <Link destination={url} modifiers={[accessibilityLabel(label)]}>
        {child}
      </Link>
    );

  const eventRow = (event: GlanceRow, big: boolean) =>
    tappable(
      event.url,
      said(event, 'Event'),
      big ? (
        <VStack alignment="leading" spacing={0}>
          <Text
            modifiers={[
              font({ textStyle: small ? 'title' : 'title2', weight: 'semibold' }),
              monospacedDigit(),
              foregroundStyle(ink),
              lineLimit(1),
            ]}
          >
            {event.time}
          </Text>
          <Text
            modifiers={[
              font({ textStyle: 'subheadline', weight: 'medium' }),
              foregroundStyle(ink),
              lineLimit(small ? 2 : 1),
              privacySensitive(!!event.title),
            ]}
          >
            {titleOf(event, 'Event')}
          </Text>
        </VStack>
      ) : (
        <HStack
          spacing={8}
          modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(muted), lineLimit(1)]}
        >
          <Text>{event.time}</Text>
          <Text modifiers={[privacySensitive(!!event.title)]}>{titleOf(event, 'Event')}</Text>
        </HStack>
      ),
    );

  const taskRow = (task: GlanceRow) => {
    const done = ticked.indexOf(task.id) >= 0;
    const mark = (
      <Image
        systemName={done ? 'checkmark.circle.fill' : 'circle'}
        size={16}
        color={done ? ink : muted}
      />
    );
    const words = (
      <HStack
        spacing={8}
        modifiers={[
          font({ textStyle: 'subheadline' }),
          foregroundStyle(done ? muted : ink),
          lineLimit(1),
        ]}
      >
        {task.time ? <Text>{task.time}</Text> : null}
        <Text
          modifiers={[
            strikethrough({ isActive: done, pattern: 'solid' }),
            privacySensitive(!!task.title),
          ]}
        >
          {titleOf(task, 'Task')}
        </Text>
      </HStack>
    );
    return (
      <HStack key={task.id} spacing={8}>
        {props.canTick && !done ? (
          <Button
            target={'tick:' + task.id}
            onPress={() => ({ ticked: ticked.concat(task.id) })}
            modifiers={[
              buttonStyle('plain'),
              accessibilityLabel('Mark done' + (task.title ? ': ' + task.title : '')),
            ]}
          >
            {mark}
          </Button>
        ) : (
          mark
        )}
        {tappable(task.url, said(task, 'Task'), words)}
        <Spacer />
      </HStack>
    );
  };

  const shownTasks = tasks.slice(0, large ? 5 : small ? (next ? 1 : 3) : next ? 2 : 4);
  const shownEvents = events.slice(0, large ? 3 : 1);
  const hiddenMore =
    (props.moreEvents || 0) +
    (props.moreTasks || 0) +
    (events.length - shownEvents.length) +
    (tasks.length - shownTasks.length);
  const root = [
    frame({ maxWidth: 10000, maxHeight: 10000, alignment: 'topLeading' }),
    dynamicTypeSize({ max: 'xLarge' }),
    opacity(environment.isLuminanceReduced ? 0.7 : 1),
    containerBackground(
      {
        type: 'linearGradient',
        colors: ['#2c2c2c', '#111111'],
        startPoint: { x: 0, y: 0 },
        endPoint: { x: 1, y: 1 },
      },
      'widget',
    ),
    ...(small ? [widgetURL(waiting ? 'maxelle:///waiting' : next ? next.url : 'maxelle:///')] : []),
  ];

  if (props.old || empty)
    return (
      <VStack spacing={8} modifiers={root}>
        <Spacer />
        {picture('maxelle', large ? 96 : 52)}
        <Text
          modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(muted), lineLimit(2)]}
        >
          {props.old ? "Open Maxelle for today's plan." : 'Nothing planned. Enjoy it.'}
        </Text>
        <HStack>
          <Spacer />
        </HStack>
        <Spacer />
      </VStack>
    );

  return (
    <VStack alignment="leading" spacing={large ? 10 : 4} modifiers={root}>
      {shownEvents.map((event, index) => (
        <VStack key={event.id} alignment="leading">
          {eventRow(event, index === 0)}
        </VStack>
      ))}
      {shownTasks.map(taskRow)}
      {hiddenMore > 0 && !small ? (
        <Text modifiers={[font({ textStyle: 'caption' }), foregroundStyle(muted), lineLimit(1)]}>
          {hiddenMore + ' more'}
        </Text>
      ) : null}
      {!shownEvents.length && !shownTasks.length && hiddenMore > 0 ? (
        <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(ink)]}>
          {hiddenMore + ' on your plan'}
        </Text>
      ) : null}
      <Spacer />
      {waiting
        ? tappable(
            'maxelle:///waiting',
            props.waitingLine,
            <Text
              modifiers={[
                font({ textStyle: 'footnote', weight: 'semibold' }),
                foregroundStyle(ink),
                lineLimit(small ? 2 : 1),
              ]}
            >
              {props.waitingLine}
            </Text>,
          )
        : null}
      {large && props.done ? (
        <HStack spacing={8}>
          {picture(props.done.shape, 28)}
          <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(muted), lineLimit(2)]}>
            {props.done.line}
          </Text>
          <Spacer />
        </HStack>
      ) : null}
    </VStack>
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
