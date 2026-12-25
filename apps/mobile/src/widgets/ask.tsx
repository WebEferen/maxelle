import { HStack, Image, Link, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityHidden,
  accessibilityLabel,
  containerBackground,
  dynamicTypeSize,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  opacity,
  resizable,
  widgetAccentedRenderingMode,
  widgetURL,
} from '@expo/ui/swift-ui/modifiers';
import { createWidget, type WidgetEnvironment } from 'expo-widgets';

export interface AskProps {
  art: string;
  /** Without it a link from here only opens the message box. */
  code: string;
}

/** Runs alone inside the widget: everything it uses has to be declared in it. */
function AskMaxelle(props: AskProps, environment: WidgetEnvironment) {
  'widget';
  const ink = '#f5f5f5';
  // iOS gives a small widget one place to tap.
  const small = environment.widgetFamily === 'systemSmall';
  const link = (what: string) =>
    'maxelle:///?do=' + what + (props.code ? '&code=' + props.code : '');
  const root = [
    frame({ maxWidth: 10000, maxHeight: 10000 }),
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
  ];
  const logo = (side: number) =>
    props.art ? (
      <Image
        uiImage={props.art + 'maxelle.png'}
        modifiers={[
          resizable(),
          widgetAccentedRenderingMode('desaturated'),
          frame({ width: side, height: side }),
          accessibilityHidden(true),
        ]}
      />
    ) : null;
  const name = (
    <Text
      modifiers={[
        font({ textStyle: 'headline', weight: 'semibold' }),
        foregroundStyle(ink),
        lineLimit(1),
      ]}
    >
      Ask Maxelle
    </Text>
  );
  if (small)
    return (
      <VStack
        spacing={8}
        modifiers={[...root, widgetURL(link('write')), accessibilityLabel('Write to Maxelle')]}
      >
        {logo(72)}
        {name}
      </VStack>
    );
  const target = (label: string, symbol: 'square.and.pencil' | 'mic' | 'camera', url: string) => (
    <Link destination={url} modifiers={[accessibilityLabel(label + ' to Maxelle')]}>
      <VStack spacing={4} modifiers={[frame({ minWidth: 72, minHeight: 48 })]}>
        <Image systemName={symbol} size={22} color={ink} />
        <Text modifiers={[font({ textStyle: 'caption' }), foregroundStyle(ink), lineLimit(1)]}>
          {label}
        </Text>
      </VStack>
    </Link>
  );
  return (
    <VStack spacing={12} modifiers={root}>
      <HStack spacing={8}>
        {logo(44)}
        {name}
        <Spacer />
      </HStack>
      <HStack>
        {target('Write', 'square.and.pencil', link('write'))}
        <Spacer />
        {target('Dictate', 'mic', link('dictate'))}
        <Spacer />
        {target('Photo', 'camera', link('photo'))}
      </HStack>
    </VStack>
  );
}

export default createWidget<AskProps>('AskMaxelle', AskMaxelle, { art: '', code: '' });
