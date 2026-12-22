import { useState } from 'react';
import { Platform, StyleSheet, TextInput } from 'react-native';
import { Glass, Round } from './controls';
import { colors, fonts } from './theme';

export function Composer({
  placeholder,
  onSend,
  onStop,
}: {
  placeholder: string;
  onSend: (text: string) => Promise<void> | void;
  /** Present while a reply is being written. */
  onStop?: () => void;
}) {
  const [text, setText] = useState('');
  const send = async () => {
    const said = text.trim();
    if (!said) return;
    setText('');
    try {
      await onSend(said);
    } catch {
      setText(said);
    }
  };
  return (
    <Glass radius={29} style={styles.bar}>
      <TextInput
        accessibilityLabel="Message"
        placeholder={placeholder}
        placeholderTextColor={colors.dim}
        keyboardAppearance="dark"
        maxFontSizeMultiplier={2}
        maxLength={12000}
        multiline
        // A text area on the web starts two lines tall.
        {...(Platform.OS === 'web' ? { rows: 1 } : {})}
        value={text}
        onChangeText={setText}
        style={styles.input}
      />
      {onStop ? (
        <Round icon="stop" label="Stop the reply" onPress={onStop} />
      ) : (
        <Round icon="send" label="Send" solid disabled={!text.trim()} onPress={() => void send()} />
      )}
    </Glass>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'flex-end', gap: 6, padding: 6, paddingLeft: 18 },
  input: {
    flex: 1,
    minHeight: 44,
    maxHeight: 140,
    paddingTop: 11,
    paddingBottom: 11,
    color: colors.ink,
    fontFamily: fonts.body,
    fontSize: 16,
  },
});
