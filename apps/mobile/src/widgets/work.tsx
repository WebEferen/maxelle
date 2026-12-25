import { HStack, Image, Link, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityHidden,
  accessibilityLabel,
  activityBackgroundTint,
  dynamicTypeSize,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  monospacedDigit,
  multilineTextAlignment,
  padding,
  resizable,
} from '@expo/ui/swift-ui/modifiers';
import { createLiveActivity, type LiveActivityEnvironment } from 'expo-widgets';
import type { WorkProps } from '../logic/glance';

/** Runs alone inside the widget: everything it uses has to be declared in it. */
function Work(props: WorkProps, environment: LiveActivityEnvironment) {
  'widget';
  const ink = '#f5f5f5';
  const muted = '#b6b6b6';
  const over = props.phase === 'done';
  // Nothing tells the app what happened while it was away, so it claims nothing.
  const stale = !!environment.isStale && !over;
  const waits = props.phase === 'waiting' && !stale;
  const counted = !stale && props.total > 0;
  const title = stale
    ? 'Open Maxelle for the latest'
    : over
      ? 'Done'
      : waits
        ? 'Waits for your yes'
        : props.who
          ? props.who + ' is working'
          : props.total
            ? 'Your team is working'
            : 'Maxelle is working';
  const under = stale || over ? '' : props.doing;
  const count = props.done + '/' + props.total;
  // A push knows no folder of pictures, so a symbol stands in until the app is opened.
  const picture = (name: string, side: number) =>
    props.art ? (
      <Image
        uiImage={props.art + name + '.png'}
        modifiers={[resizable(), frame({ width: side, height: side }), accessibilityHidden(true)]}
      />
    ) : (
      <Image systemName="sparkles" size={side * 0.6} color={ink} />
    );
  const elapsed = (width: number) =>
    stale || over ? null : (
      <Text
        timerInterval={{
          lower: new Date(props.since),
          upper: new Date(props.since + 8 * 3600000),
        }}
        countsDown={false}
        modifiers={[
          font({ textStyle: 'footnote' }),
          monospacedDigit(),
          foregroundStyle(muted),
          multilineTextAlignment('trailing'),
          frame({ width, alignment: 'trailing' }),
        ]}
      />
    );
  const head = (
    <Text
      modifiers={[
        font({ textStyle: 'headline', weight: 'semibold' }),
        foregroundStyle(ink),
        lineLimit(2),
      ]}
    >
      {title}
    </Text>
  );
  const sub = under ? (
    <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(muted), lineLimit(1)]}>
      {under}
    </Text>
  ) : null;
  const parts = counted ? (
    <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(muted), lineLimit(1)]}>
      {props.done + ' of ' + props.total + ' parts done'}
    </Text>
  ) : null;
  // It only opens the app. Nothing is approved from here.
  const open = waits ? (
    <Link destination={props.url} modifiers={[accessibilityLabel('Open what waits for your yes')]}>
      <Text modifiers={[font({ textStyle: 'headline', weight: 'bold' }), foregroundStyle(ink)]}>
        Open ›
      </Text>
    </Link>
  ) : null;
  const dot = <Image systemName={stale ? 'circle' : 'circle.fill'} size={9} color={ink} />;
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
        {picture(props.shape, 48)}
        <VStack alignment="leading" spacing={2}>
          {head}
          {sub}
          {parts}
        </VStack>
        <Spacer />
        <VStack alignment="trailing" spacing={6}>
          {elapsed(56)}
          {open}
        </VStack>
      </HStack>
    ),
    compactLeading: picture('head', 22),
    compactTrailing:
      counted && !over ? (
        <Text
          modifiers={[font({ textStyle: 'footnote' }), monospacedDigit(), foregroundStyle(ink)]}
        >
          {waits ? count + ' •' : count}
        </Text>
      ) : (
        dot
      ),
    minimal: picture('head', 22),
    expandedLeading: picture(props.shape, 44),
    expandedTrailing: elapsed(56),
    expandedBottom: (
      <HStack modifiers={[dynamicTypeSize({ max: 'large' })]}>
        <VStack alignment="leading" spacing={2}>
          {head}
          {sub}
          {parts}
        </VStack>
        <Spacer />
        {open}
      </HStack>
    ),
  };
}

export default createLiveActivity<WorkProps>('Work', Work);
