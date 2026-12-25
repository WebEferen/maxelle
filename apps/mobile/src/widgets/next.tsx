import { HStack, Image, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityHidden,
  activityBackgroundTint,
  dynamicTypeSize,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  monospacedDigit,
  multilineTextAlignment,
  padding,
  privacySensitive,
  resizable,
} from '@expo/ui/swift-ui/modifiers';
import { createLiveActivity, type LiveActivityEnvironment } from 'expo-widgets';
import type { NextProps } from '../logic/glance';

/** Runs alone inside the widget: everything it uses has to be declared in it. */
function Next(props: NextProps, environment: LiveActivityEnvironment) {
  'widget';
  const ink = '#f5f5f5';
  const muted = '#b6b6b6';
  // The stale date is the start itself, so this turns over without the app.
  const started = !!environment.isStale;
  const picture = (side: number) =>
    props.art ? (
      <Image
        uiImage={props.art + 'head.png'}
        modifiers={[resizable(), frame({ width: side, height: side }), accessibilityHidden(true)]}
      />
    ) : null;
  const countdown = (width: number, big: boolean) =>
    started ? (
      <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(ink)]}>{props.time}</Text>
    ) : (
      <Text
        timerInterval={{ lower: new Date(props.since), upper: new Date(props.start) }}
        countsDown={true}
        modifiers={[
          font({ textStyle: big ? 'title2' : 'footnote', weight: 'semibold' }),
          monospacedDigit(),
          foregroundStyle(ink),
          multilineTextAlignment('trailing'),
          frame({ width, alignment: 'trailing' }),
        ]}
      />
    );
  const words = (
    <VStack alignment="leading" spacing={2}>
      <Text
        modifiers={[
          font({ textStyle: 'headline', weight: 'semibold' }),
          foregroundStyle(ink),
          lineLimit(2),
          privacySensitive(!!props.title),
        ]}
      >
        {props.title || 'Next up'}
      </Text>
      <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(muted), lineLimit(1)]}>
        {(started ? 'Started at ' : 'Starts at ') + props.time}
      </Text>
    </VStack>
  );
  return {
    banner: (
      <HStack
        spacing={12}
        modifiers={[
          padding({ all: 16 }),
          dynamicTypeSize({ max: 'xLarge' }),
          activityBackgroundTint('#111111'),
        ]}
      >
        {picture(40)}
        {words}
        <Spacer />
        {countdown(92, true)}
      </HStack>
    ),
    compactLeading: picture(22),
    compactTrailing: countdown(52, false),
    minimal: picture(22),
    expandedLeading: picture(40),
    expandedTrailing: countdown(92, true),
    expandedBottom: (
      <HStack>
        {words}
        <Spacer />
      </HStack>
    ),
  };
}

export default createLiveActivity<NextProps>('Next', Next);
