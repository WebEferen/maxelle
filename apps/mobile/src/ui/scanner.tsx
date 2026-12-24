import { CameraView } from 'expo-camera';
import { useRef } from 'react';
import { Modal, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { pairCode } from '../../../../packages/sync/pair';
import { Button } from './controls';
import { T } from './text';
import { colors } from './theme';

/** The camera over the whole screen, until it sees a sync code. */
export function Scanner({
  onCode,
  onClose,
  onError,
  read = pairCode,
  title = 'Scan the code',
  where = 'On your computer, open Settings, Account and sync, and choose Show code.',
}: {
  /** Picks the code this scan is for and ignores any other. */
  read?: (data: string) => string | undefined;
  title?: string;
  where?: string;
  onCode: (code: string) => void;
  onClose: () => void;
  onError: () => void;
}) {
  const insets = useSafeAreaInsets();
  // The camera reports the same code many times a second.
  const done = useRef(false);
  return (
    <Modal visible animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.screen}>
        <CameraView
          testID="camera"
          style={StyleSheet.absoluteFill}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onMountError={onError}
          onBarcodeScanned={({ data }) => {
            const code = read(data);
            if (!code || done.current) return;
            done.current = true;
            onCode(code);
          }}
        />
        <View style={[styles.bar, { paddingTop: insets.top + 16 }]}>
          <T kind="heading" accessibilityRole="header">
            {title}
          </T>
          <T kind="note" style={{ color: colors.ink }}>
            {where}
          </T>
        </View>
        <View pointerEvents="none" style={styles.frame} />
        <View style={[styles.bar, { paddingBottom: insets.bottom + 16 }]}>
          <Button label="Type it instead" kind="secondary" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, justifyContent: 'space-between', backgroundColor: colors.background },
  bar: { padding: 20, gap: 6, backgroundColor: 'rgba(17, 17, 17, 0.82)' },
  frame: {
    width: 240,
    height: 240,
    alignSelf: 'center',
    borderRadius: 28,
    borderWidth: 2,
    borderColor: colors.solid,
  },
});
