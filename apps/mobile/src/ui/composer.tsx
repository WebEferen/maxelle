import { mentionsIn, offeredServices, type ChatChoice, type ChatMention } from '@maxelle/core';
import type { Prepared } from '../logic/projects';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  AccessibilityInfo,
  AppState,
  Image,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { addPicked, isImage, type Picked } from '../logic/attachments';
import { caretAfter, erased, nameable, offers, type Offer } from '../logic/named';
import { useCloud, usePhone, useWorkspace } from '../services/context';
import { AddMenu } from './add-menu';
import { Notice, Round } from './controls';
import { DictationButton } from './dictation-button';
import { Glint } from './glint';
import { Icon } from './icon';
import { MenuRow } from './menu-row';
import { takePhoto } from './pick';
import { Face } from './portrait';
import { fromPress, type Origin } from './origin';
import { Surface } from './surface';
import { T } from './text';
import { caret, colors, fonts, target } from './theme';
import { dictationStatus, useDictation } from './use-dictation';

/** The most one message may hold. */
const longest = 12000;

export function Composer({
  placeholder,
  onSend,
  onStop,
  start,
  onStarted,
  roomId = '',
  members = [],
  initial,
}: {
  placeholder: string;
  onSend: (text: string, files: Picked[], mentions: ChatMention[]) => Promise<void> | void;
  /** Present while a reply is being written. */
  onStop?: () => void;
  /** What a link into the app asked to begin with. */
  start?: 'write' | 'dictate' | 'photo' | undefined;
  onStarted?: () => void;
  /** The conversation it writes in. "#" does not offer it. */
  roomId?: string;
  members?: readonly string[];
  /** A prepared message, which the person can change before sending. */
  initial?: Prepared | undefined;
}) {
  const [text, setText] = useState(initial?.text ?? '');
  const [files, setFiles] = useState<Picked[]>([]);
  const [problem, setProblem] = useState('');
  const [menu, setMenu] = useState<{ origin?: Origin | undefined; start?: 'model' }>();
  const [picked, setPicked] = useState<ChatChoice[]>(initial?.picked ?? []);
  const [cursor, setCursor] = useState(0);
  const router = useRouter();
  const workspace = useWorkspace();
  const { works } = usePhone();
  const cloud = useCloud();
  const computer = cloud.state === 'on' && works !== 'phone';
  const reach = { computer, cloudComputer: computer && cloud.plan !== 'basic' };
  const named = mentionsIn(text, picked);
  const titles = named.map(({ title }) => title);
  const offered = offers(text, Math.min(cursor, text.length), {
    agents: workspace.agents,
    members,
    chats: nameable(workspace, reach, roomId),
    picked: named,
    services: offeredServices(workspace),
    reach,
  });
  const count = offered.found.length;
  const offering = count > 0;
  useEffect(() => {
    if (offering)
      AccessibilityInfo.announceForAccessibility(
        `${count} ${count === 1 ? 'suggestion' : 'suggestions'} above the message`,
      );
  }, [offering]);
  const write = (next: string) => {
    setCursor(caretAfter(text, next));
    setText(next);
  };
  const choose = ({ insert = '', chat, opens }: Offer) => {
    const before = text.slice(0, offered.start) + insert;
    if (chat) setPicked([...picked.filter(({ title }) => title !== chat.title), chat]);
    setText(before + text.slice(cursor));
    setCursor(before.length);
    if (!opens) return;
    Keyboard.dismiss();
    if (opens === 'model') setMenu({ start: 'model' });
    else router.push(opens);
  };
  const atEnd = (words: string) => write(`${text}${text && !/\s$/.test(text) ? ' ' : ''}${words}`);
  const { fontScale } = useWindowDimensions();
  const plus = useRef<ComponentRef<typeof View>>(null);
  const empty = !text.trim() && !files.length;
  const dictation = useDictation(text, setText, longest, setProblem);
  const listening = dictation.phase !== 'idle';
  const send = async () => {
    if (empty) return;
    dictation.cancel();
    const said = text.trim();
    const sent = files;
    setText('');
    setFiles([]);
    setProblem('');
    try {
      await onSend(
        said,
        sent,
        named.map(({ kind, id, title }) => ({ kind, id, title })),
      );
      setPicked([]);
    } catch (reason) {
      setText(said);
      setFiles(sent);
      setProblem(reason instanceof Error ? reason.message : 'That did not work.');
    }
  };
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const begin = async (what: NonNullable<typeof start>) => {
    if (what === 'write') input.current?.focus();
    else if (what === 'dictate') {
      if (dictation.available && !listening) dictation.toggle();
    } else {
      const found = await takePhoto().catch(() => undefined);
      if (found?.length) setFiles((now) => addPicked(now, found).files);
      else if (!found) setProblem('Maxelle may not use the camera.');
    }
  };
  useEffect(() => {
    if (!start) return;
    let began = false;
    // The microphone and the camera wait until the app is in front.
    const go = () => {
      if (began || AppState.currentState === 'background') return;
      began = true;
      onStarted?.();
      void begin(start);
    };
    const state = AppState.addEventListener('change', (next) => next === 'active' && go());
    go();
    return () => state.remove();
  }, [start]);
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
      {offering ? (
        <ScrollView keyboardShouldPersistTaps="handled" style={styles.offered}>
          {offered.found.map((offer) => (
            <MenuRow
              key={offer.key}
              icon={offer.icon}
              leading={offer.agent ? <Face agent={offer.agent} size={34} /> : undefined}
              title={offer.title}
              note={offer.note}
              onPress={() => choose(offer)}
            />
          ))}
        </ScrollView>
      ) : null}
      {named.length ? (
        <View style={styles.named}>
          {named.map(({ id, title }) => (
            <View key={id} style={styles.badge}>
              <T kind="small" numberOfLines={1} style={styles.name}>
                #{title}
              </T>
            </View>
          ))}
        </View>
      ) : null}
      {problem ? (
        <View style={styles.problem}>
          <Notice text={problem} />
        </View>
      ) : null}
      {listening ? (
        <T kind="small" accessibilityLiveRegion="polite" style={styles.status}>
          {dictationStatus[dictation.phase]}
        </T>
      ) : null}
      <View style={styles.line}>
        <Round
          ref={plus}
          icon="plus"
          label="Add to the message"
          onPress={(event) => {
            dictation.cancel();
            fromPress(event, (origin) => setMenu({ origin }));
            Keyboard.dismiss();
          }}
        />
        <TextInput
          ref={input}
          accessibilityLabel="Message"
          // The longer one does not fit beside the buttons in large text.
          placeholder={dictation.available && fontScale > 1.3 ? 'Message' : placeholder}
          // Lighter than on a solid field: the glass can have something bright behind it.
          placeholderTextColor="#d0d0d0"
          keyboardAppearance="dark"
          {...caret}
          maxFontSizeMultiplier={2}
          maxLength={longest}
          multiline
          // A text area on the web starts two lines tall.
          {...(Platform.OS === 'web' ? { rows: 1 } : {})}
          value={text}
          onChangeText={(next) => {
            // Typing takes over from speaking.
            if (next !== text) dictation.cancel();
            write(erased(text, next, titles));
          }}
          onSelectionChange={({ nativeEvent: { selection } }) => setCursor(selection.end)}
          // iOS keeps the height of what was sent, which leaves the empty field above the buttons.
          style={[styles.input, !text && { height: 22 + 22 * Math.min(2, fontScale) }]}
        />
        {dictation.available ? (
          <DictationButton
            listening={listening}
            level={dictation.level}
            onPress={dictation.toggle}
          />
        ) : null}
        {onStop ? (
          <Round icon="stop" label="Stop the reply" onPress={onStop} />
        ) : (
          <Round icon="send" label="Send" solid disabled={empty} onPress={() => void send()} />
        )}
      </View>
      {menu ? (
        <AddMenu
          origin={menu.origin}
          start={menu.start}
          count={files.length}
          onClose={close}
          onFiles={(found) => {
            const next = addPicked(files, found);
            setFiles(next.files);
            setProblem(next.problem);
          }}
          onName={() => atEnd('#')}
          {...(computer ? { onDocument: () => atEnd('!') } : {})}
          onTeam={() => write('Work on this as a team: ' + text)}
          onMention={(name) => atEnd(`@${name} `)}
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
  status: { paddingHorizontal: 10, paddingBottom: 6 },
  // Four rows and a half, so that it shows there is more.
  offered: { maxHeight: 216, marginHorizontal: 8, marginBottom: 6 },
  named: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 8, paddingBottom: 6 },
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: 'rgba(58, 58, 58, 0.96)',
  },
  input: {
    flex: 1,
    minWidth: 0,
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
