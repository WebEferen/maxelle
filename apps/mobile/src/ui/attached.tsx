import type { MessageFile } from '@maxelle/core';
import { useState } from 'react';
import { Image, Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { isImage } from '../logic/attachments';
import { useServices } from '../services/context';
import { Round } from './controls';
import { Icon } from './icon';
import { T } from './text';
import { colors } from './theme';

/** The files of a message the person sent. Their bytes are only on the device they were added on. */
export function Attached({ files }: { files: MessageFile[] }) {
  const { files: store } = useServices();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState<{ name: string; uri: string }>();
  return (
    <View style={styles.all}>
      <View style={styles.list}>
        {files.map((file) => {
          const uri = isImage(file.name) ? store.uri(file) : null;
          return uri ? (
            <Pressable
              key={file.id}
              accessibilityRole="button"
              accessibilityLabel={`Open ${file.name}`}
              onPress={() => setOpen({ name: file.name, uri })}
            >
              <Image source={{ uri }} style={styles.picture} />
            </Pressable>
          ) : (
            <View
              key={file.id}
              accessible
              accessibilityLabel={`File ${file.name}`}
              style={styles.card}
            >
              <Icon name="note" size={20} />
              <T kind="small" numberOfLines={1} style={{ flexShrink: 1, color: colors.ink }}>
                {file.name}
              </T>
            </View>
          );
        })}
      </View>
      <T kind="small">Files stay on the device they were added on</T>
      {open ? (
        <Modal visible transparent animationType="fade" onRequestClose={() => setOpen(undefined)}>
          <View accessibilityViewIsModal style={styles.viewer}>
            <Image
              accessibilityLabel={open.name}
              source={{ uri: open.uri }}
              resizeMode="contain"
              style={{ flex: 1 }}
            />
            <View style={[styles.close, { top: insets.top + 8 }]}>
              <Round icon="close" label="Close the picture" onPress={() => setOpen(undefined)} />
            </View>
          </View>
        </Modal>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  all: { alignSelf: 'flex-end', alignItems: 'flex-end', gap: 6, maxWidth: '85%' },
  list: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
  picture: { width: 130, height: 130, borderRadius: 16, backgroundColor: colors.soft },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.soft,
  },
  viewer: { flex: 1, backgroundColor: '#000' },
  close: { position: 'absolute', right: 14 },
});
