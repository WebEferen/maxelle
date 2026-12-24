import { useLocalSearchParams, useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fileOf } from '../../logic/fetcher';
import { useFetching, useServices, useWorkspace } from '../../services/context';
import { Button, Empty, Notice, Round } from '../../ui/controls';
import { FileRow } from '../../ui/file-row';
import { Preview } from '../../ui/preview';
import { T } from '../../ui/text';
import { colors } from '../../ui/theme';
import { useRun } from '../../ui/use-run';

export default function FilePage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const file = fileOf(useWorkspace(), id);
  const { files } = useServices();
  useFetching();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { error, run } = useRun();
  const uri = file ? files.uri(file) : null;
  return (
    <View
      role="main"
      style={[styles.screen, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 10 }]}
    >
      <View style={styles.header}>
        <Round
          icon="left"
          label="Back"
          plain
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/chats'))}
        />
        <T kind="heading" accessibilityRole="header" numberOfLines={2} style={{ flex: 1 }}>
          {file?.name ?? 'File'}
        </T>
      </View>
      {!file ? (
        <Empty title="This file is gone" text="Its message may have been removed." />
      ) : uri ? (
        <>
          <Preview file={file} uri={uri} />
          <View style={styles.footer}>
            <Notice text={error} />
            <Button
              label="Open in another app"
              kind="secondary"
              onPress={() => void run(() => files.share(file))}
            />
          </View>
        </>
      ) : (
        <View style={{ padding: 18 }}>
          <FileRow file={file} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingLeft: 8,
    paddingRight: 14,
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  footer: { paddingHorizontal: 14, paddingTop: 10, gap: 6 },
});
