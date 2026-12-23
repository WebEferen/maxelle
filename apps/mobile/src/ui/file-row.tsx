import { fileKind, type MessageFile } from '@maxelle/core';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { isImage } from '../logic/attachments';
import { sizeLabel } from '../logic/views';
import { useCloud, useFetching, useServices } from '../services/context';
import { Button, Notice, Round } from './controls';
import { Glint } from './glint';
import { Icon } from './icon';
import { T } from './text';
import { colors } from './theme';

/** Kinds the phone cannot show. */
const onComputer: Record<string, string> = {
  maxslides: 'Presentation',
  maxcanvas: 'Canvas',
  html: 'Web page',
};

/** A file of a message: opens when it is on this phone, and is fetched when it is not. */
export function FileRow({ file }: { file: MessageFile }) {
  const kind = onComputer[fileKind(file.name) ?? ''];
  return kind ? <ComputerFile file={file} kind={kind} /> : <PhoneFile file={file} />;
}

function ComputerFile({ file, kind }: { file: MessageFile; kind: string }) {
  const name = file.name.replace(/\.[^.]+$/, '');
  const about = `${kind}. Opens on the computer`;
  return (
    <View style={styles.all}>
      <View style={styles.card}>
        <View accessible accessibilityLabel={`${name}. ${about}`} style={styles.press}>
          <Icon name="note" size={20} />
          <View style={{ flexShrink: 1 }}>
            <T kind="item" numberOfLines={1} ellipsizeMode="middle">
              {name}
            </T>
            <T kind="small">{about}</T>
          </View>
        </View>
      </View>
    </View>
  );
}

function PhoneFile({ file }: { file: MessageFile }) {
  const { files, fetcher } = useServices();
  const fetching = useFetching()[file.id];
  const cloud = useCloud();
  const router = useRouter();
  const [off, setOff] = useState(false);
  const here = !!files.uri(file);
  const waiting = !here && fetching?.state === 'waiting';
  const failed = !here && fetching?.state === 'failed' ? fetching : undefined;
  const offline = !here && cloud.state !== 'on' && (off || waiting);
  const press = () => {
    if (here) router.push(`/file/${file.id}`);
    else if (cloud.state !== 'on') setOff(true);
    else fetcher.get(file);
  };
  const about = waiting && !offline ? `Waiting for ${fetching.from}` : sizeLabel(file.size);
  return (
    <View style={styles.all}>
      <View style={styles.card}>
        {waiting && !offline ? <Glint radius={16} pause={300} /> : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${here ? 'Open' : 'Get'} ${file.name}, ${about}`}
          accessibilityState={{ disabled: waiting }}
          disabled={waiting}
          onPress={press}
          style={({ pressed }) => [styles.press, pressed && { opacity: 0.6 }]}
        >
          <Icon name={isImage(file.name) ? 'image' : 'note'} size={20} />
          <View style={{ flexShrink: 1 }}>
            <T kind="item" numberOfLines={1} ellipsizeMode="middle">
              {file.name}
            </T>
            <T kind="small" accessibilityLiveRegion="polite">
              {about}
            </T>
          </View>
        </Pressable>
        {waiting ? (
          <Round
            icon="close"
            label={`Cancel ${file.name}`}
            plain
            onPress={() => fetcher.cancel(file.id)}
          />
        ) : null}
      </View>
      {offline ? (
        <>
          <Notice text="Turn on syncing to get this file from your computer." />
          <Button label="Settings" kind="secondary" onPress={() => router.push('/settings')} />
        </>
      ) : failed ? (
        <>
          <Notice text={failed.error} />
          <Button label="Try again" kind="secondary" onPress={press} />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  all: { alignItems: 'flex-start', gap: 6, maxWidth: '100%' },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    maxWidth: '100%',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.soft,
  },
  press: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 52,
    paddingVertical: 6,
    paddingHorizontal: 14,
  },
});
