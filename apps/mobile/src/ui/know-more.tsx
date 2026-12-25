import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { IconName } from '../../../../packages/design-system/icons';
import { Button } from './controls';
import { Icon } from './icon';
import { fromPress, type Origin } from './origin';
import { Sheet, useSheet } from './sheet';
import { T } from './text';
import { colors, target } from './theme';

export interface Point {
  icon: IconName;
  title: string;
  text: string;
}

/** Keeps a long explanation out of a row: a small link that opens it as a sheet. */
export function KnowMore({
  about,
  icon,
  points,
}: {
  about: string;
  icon: IconName;
  points: readonly Point[];
}) {
  const [from, setFrom] = useState<{ origin?: Origin | undefined }>();
  const close = () => setFrom(undefined);
  const sheet = useSheet(close);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Know more: ${about}`}
        onPress={(event) => fromPress(event, (origin) => setFrom({ origin }))}
        style={({ pressed }) => [styles.link, pressed && { opacity: 0.7 }]}
      >
        <Icon name={icon} size={16} />
        <T kind="label">Know more</T>
      </Pressable>
      {from ? (
        <Sheet ref={sheet.ref} origin={from.origin} onClose={close}>
          <T kind="heading" accessibilityRole="header">
            {about}
          </T>
          {points.map((point) => (
            <View key={point.title} accessible style={styles.point}>
              <View style={styles.tile}>
                <Icon name={point.icon} size={18} />
              </View>
              <View style={{ flex: 1 }}>
                <T kind="item">{point.title}</T>
                <T kind="small">{point.text}</T>
              </View>
            </View>
          ))}
          <Button label="Done" style={{ marginTop: 12 }} onPress={sheet.close} />
        </Sheet>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  link: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    minHeight: target,
  },
  point: { flexDirection: 'row', gap: 12, paddingVertical: 8 },
  tile: {
    width: 36,
    height: 36,
    borderRadius: 11,
    backgroundColor: colors.soft,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
