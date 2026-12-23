import type { MessageFile } from '@maxelle/core';
import { useRouter } from 'expo-router';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import { isImage } from '../logic/attachments';
import { useServices } from '../services/context';
import { FileRow } from './file-row';
import { colors } from './theme';

/** The files of a message the person sent. */
export function Attached({ files }: { files: MessageFile[] }) {
  const { files: store } = useServices();
  const router = useRouter();
  return (
    <View style={styles.all}>
      {files.map((file) => {
        const uri = isImage(file.name) ? store.uri(file) : null;
        return uri ? (
          <Pressable
            key={file.id}
            accessibilityRole="button"
            accessibilityLabel={`Open ${file.name}`}
            onPress={() => router.push(`/file/${file.id}`)}
          >
            <Image source={{ uri }} style={styles.picture} />
          </Pressable>
        ) : (
          <FileRow key={file.id} file={file} />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  all: {
    alignSelf: 'flex-end',
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 8,
    maxWidth: '85%',
  },
  picture: { width: 130, height: 130, borderRadius: 16, backgroundColor: colors.soft },
});
