import { Column, Image, Row, Text } from '@expo/ui/jetpack-compose';
import {
  background,
  cornerRadius,
  fillMaxSize,
  openURL,
  padding,
  paddingAll,
  size,
} from '@expo/ui/jetpack-compose/modifiers';
import { createWidget } from 'expo-widgets';
import type { AskProps } from './ask';

/** Runs alone inside the widget: everything it uses has to be declared in it. */
function AskMaxelle(props: AskProps) {
  'widget';
  const ink = '#f5f5f5';
  const link = (what: string) =>
    'maxelle:///?do=' + what + (props.code ? '&code=' + props.code : '');
  const target = (label: string, url: string) => (
    <Column modifiers={[padding(12, 12, 12, 12), openURL(url)]}>
      <Text color={ink} maxLines={1} style={{ fontSize: 14, fontWeight: 'bold' }}>
        {label}
      </Text>
    </Column>
  );
  return (
    <Row
      verticalAlignment="center"
      modifiers={[fillMaxSize(), background('#1b1b1b'), cornerRadius(24), paddingAll(8)]}
    >
      {props.art ? (
        <Image
          source={{ uri: props.art + 'head.png' }}
          contentDescription="Maxelle"
          modifiers={[size(40, 40), openURL(link('write'))]}
        />
      ) : null}
      {target('Write', link('write'))}
      {target('Dictate', link('dictate'))}
      {target('Photo', link('photo'))}
    </Row>
  );
}

export default createWidget<AskProps>('AskMaxelle', AskMaxelle, { art: '', code: '' });
