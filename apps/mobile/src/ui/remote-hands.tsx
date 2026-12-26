import { useState } from 'react';
import { View } from 'react-native';
import type { Hands } from '../logic/live';
import { Button, Card, Field } from './controls';
import { T } from './text';

/** Typing, keys and scrolling on a computer this phone took over, and the steps that need a yes. */
export function RemoteHands({
  ask,
  mine,
  hands,
}: {
  ask?: { text: string } | undefined;
  mine: boolean;
  hands: Hands & { answer(yes: boolean): void };
}) {
  const [text, setText] = useState('');
  const row = { flexDirection: 'row', flexWrap: 'wrap', gap: 8 } as const;
  return (
    <>
      {ask ? (
        <Card>
          <T accessibilityRole="alert">{ask.text}</T>
          <View style={row}>
            <Button label="Go on" onPress={() => hands.answer(true)} />
            <Button label="Cancel" kind="secondary" onPress={() => hands.answer(false)} />
          </View>
        </Card>
      ) : null}
      {mine ? (
        <Card>
          <Field
            label="Type on the computer"
            value={text}
            onChangeText={setText}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <View style={row}>
            <Button
              label="Send text"
              onPress={() => {
                hands.type(text);
                setText('');
              }}
            />
            <Button label="Enter" kind="secondary" onPress={() => hands.press('Enter')} />
            <Button label="Delete" kind="secondary" onPress={() => hands.press('Backspace')} />
            <Button label="Scroll up" kind="secondary" onPress={() => hands.scroll(-1)} />
            <Button label="Scroll down" kind="secondary" onPress={() => hands.scroll(1)} />
          </View>
        </Card>
      ) : null}
    </>
  );
}
