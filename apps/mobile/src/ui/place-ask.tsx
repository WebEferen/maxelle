import { Modal, StyleSheet, View } from 'react-native';
import { Button } from './controls';
import { T } from './text';
import { colors } from './theme';

export const asks = {
  remind: {
    title: 'Remind you at the right place',
    text: 'Your phone watches for this place and tells you when you get there. Maxelle keeps no record of where you go.',
  },
  here: {
    title: 'Save where you are',
    text: 'Your phone reads where you are once, to save this place. Maxelle keeps no record of where you go.',
  },
};

/**
 * Shown before the system asks about location. One button and no way around it, as Apple wants of
 * a screen before its own question.
 */
export function PlaceAsk({ about, onContinue }: { about: keyof typeof asks; onContinue(): void }) {
  const { title, text } = asks[about];
  return (
    <Modal visible animationType="fade" onRequestClose={onContinue}>
      <View style={styles.screen} accessibilityViewIsModal>
        <View style={styles.middle}>
          <T kind="title" style={{ textAlign: 'center' }}>
            {title}
          </T>
          <T style={{ textAlign: 'center', color: colors.inkSoft }}>{text}</T>
        </View>
        <Button label="Continue" onPress={onContinue} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 24, paddingBottom: 44, backgroundColor: colors.background },
  middle: { flex: 1, justifyContent: 'center', gap: 14 },
});
