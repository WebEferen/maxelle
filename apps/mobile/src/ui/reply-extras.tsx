import type { Message } from '@maxelle/core';
import { useRouter, type Href } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import type { IconName } from '../../../../packages/design-system/icons';
import { dayLabel } from '../logic/views';
import { useWorkspace } from '../services/context';
import { Icon } from './icon';
import { T } from './text';
import { colors, target } from './theme';
import { useNow } from './use-now';

function Source({ icon, label, to }: { icon: IconName; label: string; to: Href | undefined }) {
  const router = useRouter();
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityState={{ disabled: !to }}
      disabled={!to}
      onPress={() => to && router.push(to)}
      style={({ pressed }) => [styles.source, pressed && { opacity: 0.6 }]}
    >
      <Icon name={icon} size={15} color={colors.muted} />
      <T kind="small" numberOfLines={1} style={{ flexShrink: 1 }}>
        {label}
      </T>
    </Pressable>
  );
}

/** What a reply was given: parts of documents, other chats and the messages it rests on. */
export function Sources({ message }: { message: Message }) {
  const { rooms } = useWorkspace();
  const now = useNow();
  const { sources = [], read } = message;
  if (!sources.length && !read) return null;
  const titleOf = (roomId: string) => rooms.find(({ id }) => id === roomId)?.title;
  const chat = (roomId: string, was: string, more = '') => {
    const title = titleOf(roomId);
    return {
      label: title === undefined ? `${was} (deleted)` : title + more,
      to: title === undefined ? undefined : (`/chat/${roomId}` as const),
    };
  };
  return (
    <View accessibilityLabel="Sources" style={styles.sources}>
      {sources.map(({ documentId, part, range }, index) => (
        <Source
          key={index}
          icon="documents"
          label={['Document', range ?? part].filter(Boolean).join(' · ')}
          to={`/documents/${documentId}`}
        />
      ))}
      {read?.chats.map(({ roomId, title }) => (
        <Source key={roomId} icon="chats" {...chat(roomId, title)} />
      ))}
      {read?.cited?.map(({ roomId, messageId, title, at }) => (
        <Source
          key={messageId}
          icon="chats"
          {...chat(roomId, title, `, ${dayLabel(at.slice(0, 10), now)}`)}
        />
      ))}
      {read?.cut ? <T kind="small">Only parts were read</T> : null}
    </View>
  );
}

/** One line for what was done in a folder. The details stay on the computer that did it. */
export function FolderWork({ message }: { message: Message }) {
  const lines = (message.steps ?? []).filter(({ connector }) => connector === 'folder');
  return (
    <>
      {lines.map(({ tool }, index) => (
        <View key={index} style={styles.line}>
          <Icon name="folder" size={15} color={colors.muted} />
          <T kind="small" style={{ flex: 1 }}>
            {tool}
          </T>
        </View>
      ))}
      {message.folder?.state === 'asked' ? (
        <T kind="small">Pick the folder on your computer to go on.</T>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  sources: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, alignItems: 'center' },
  source: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: target,
    maxWidth: '100%',
  },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
