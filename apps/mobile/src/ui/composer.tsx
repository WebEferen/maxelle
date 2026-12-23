import { useRef, useState, type ComponentRef } from 'react';
import {
  AccessibilityInfo,
  Image,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { addPicked, isImage, type Picked } from '../logic/attachments';
import { AddMenu } from './add-menu';
import { Notice, Round } from './controls';
import { Glint } from './glint';
import { Icon } from './icon';
import { fromPress, type Origin } from './origin';
import { Surface } from './surface';
import { T } from './text';
import { colors, fonts, target } from './theme';

export function Composer({
  placeholder,
  onSend,
  onStop,
}: {
  placeholder: string;
  onSend: (text: string, files: Picked[]) => Promise<void> | void;
  /** Present while a reply is being written. */
  onStop?: () => void;
}) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<Picked[]>([]);
  const [problem, setProblem] = useState('');
  const [menu, setMenu] = useState<{ origin?: Origin | undefined }>();
  const plus = useRef<ComponentRef<typeof View>>(null);
  const empty = !text.trim() && !files.length;
  const send = async () => {
    if (empty) return;
    const said = text.trim();
    const sent = files;
    setText('');
    setFiles([]);
    setProblem('');
    try {
      await onSend(said, sent);
    } catch (reason) {
      setText(said);
      setFiles(sent);
      setProblem(reason instanceof Error ? reason.message : 'That did not work.');
    }
  };
  const close = () => {
    setMenu(undefined);
    if (plus.current) AccessibilityInfo.sendAccessibilityEvent?.(plus.current, 'focus');
  };
  return (
    <Surface radius={29} style={styles.bar} over={empty && !onStop ? <Glint radius={29} /> : null}>
      {files.length ? (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.chips}
        >
          {files.map((file, index) => (
            <View key={file.uri + index} style={styles.chip}>
              {isImage(file.name) ? (
                <Image source={{ uri: file.uri }} style={styles.thumb} />
              ) : (
                <Icon name="note" size={20} />
              )}
              <T kind="small" numberOfLines={1} style={styles.name}>
                {file.name}
              </T>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove ${file.name}`}
                onPress={() => setFiles(files.filter((_, other) => other !== index))}
                style={styles.remove}
              >
                <Icon name="close" size={15} />
              </Pressable>
            </View>
          ))}
        </ScrollView>
      ) : null}
      {problem ? (
        <View style={styles.problem}>
          <Notice text={problem} />
        </View>
      ) : null}
      <View style={styles.line}>
        <Round
          ref={plus}
          icon="plus"
          label="Add to the message"
          onPress={(event) => {
            fromPress(event, (origin) => setMenu({ origin }));
            Keyboard.dismiss();
          }}
        />
        <TextInput
          accessibilityLabel="Message"
          placeholder={placeholder}
          // Lighter than on a solid field: the glass can have something bright behind it.
          placeholderTextColor="#d0d0d0"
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
          <Round icon="send" label="Send" solid disabled={empty} onPress={() => void send()} />
        )}
      </View>
      {menu ? (
        <AddMenu
          origin={menu.origin}
          count={files.length}
          onClose={close}
          onFiles={(found) => {
            const next = addPicked(files, found);
            setFiles(next.files);
            setProblem(next.problem);
          }}
          onMention={(name) =>
            setText((now) => `${now}${now && !/\s$/.test(now) ? ' ' : ''}@${name} `)
          }
        />
      ) : null}
    </Surface>
  );
}

const styles = StyleSheet.create({
  bar: { padding: 6 },
  line: { flexDirection: 'row', alignItems: 'flex-end', gap: 6 },
  chips: { gap: 8, paddingBottom: 6 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 8,
    borderRadius: 20,
    backgroundColor: 'rgba(58, 58, 58, 0.96)',
  },
  thumb: { width: 36, height: 36, borderRadius: 9 },
  name: { maxWidth: 140, color: colors.ink },
  remove: { width: target, height: target, alignItems: 'center', justifyContent: 'center' },
  problem: { paddingHorizontal: 10, paddingBottom: 6 },
  input: {
    flex: 1,
    minHeight: 44,
    maxHeight: 140,
    paddingTop: 11,
    paddingBottom: 11,
    paddingHorizontal: 4,
    color: colors.ink,
    fontFamily: fonts.body,
    fontSize: 16,
  },
});
