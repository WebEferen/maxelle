import { fileKind, type MessageFile } from '@maxelle/core';
import { useEffect, useState, type ReactNode } from 'react';
import { Image, Platform, ScrollView, StyleSheet, View } from 'react-native';
import {
  GestureDetector,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
} from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { WebView } from 'react-native-webview';
import { isImage } from '../logic/attachments';
import { parseCsv } from '../logic/csv';
import { useServices } from '../services/context';
import { Markdown } from './markdown';
import { T } from './text';
import { colors } from './theme';

const shown = 200_000;
const rows = 500;

function Picture({ name, uri }: { name: string; uri: string }) {
  const [box, setBox] = useState({ width: 0, height: 0 });
  const scale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const from = useSharedValue({ scale: 1, x: 0, y: 0 });
  /** The picture never leaves a gap at an edge it could cover. */
  const within = (value: number, size: number, at: number) => {
    'worklet';
    const most = (size * (at - 1)) / 2;
    return Math.min(most, Math.max(-most, value));
  };
  const pinch = usePinchGesture({
    onActivate: () => {
      from.value = { ...from.value, scale: scale.value };
    },
    onUpdate: (event) => {
      scale.value = Math.min(6, Math.max(1, from.value.scale * event.scale));
      x.value = within(x.value, box.width, scale.value);
      y.value = within(y.value, box.height, scale.value);
    },
  });
  const pan = usePanGesture({
    averageTouches: true,
    onActivate: () => {
      from.value = { ...from.value, x: x.value, y: y.value };
    },
    onUpdate: (event) => {
      x.value = within(from.value.x + event.translationX, box.width, scale.value);
      y.value = within(from.value.y + event.translationY, box.height, scale.value);
    },
  });
  const twice = useTapGesture({
    numberOfTaps: 2,
    onDeactivate: () => {
      scale.value = scale.value > 1 ? 1 : 2.5;
      x.value = 0;
      y.value = 0;
    },
  });
  const moved = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }],
  }));
  return (
    <GestureDetector gesture={useSimultaneousGestures(pinch, pan, twice)}>
      <View
        style={styles.fill}
        onLayout={({ nativeEvent: { layout } }) =>
          setBox({ width: layout.width, height: layout.height })
        }
      >
        <Animated.View style={[{ flex: 1 }, moved]}>
          <Image
            accessibilityLabel={name}
            source={{ uri }}
            resizeMode="contain"
            style={{ flex: 1, width: '100%' }}
          />
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

/** Rows of a sheet. It scrolls sideways within itself, never the whole screen. */
export function Grid({ table }: { table: string[][] }) {
  const columns = Math.min(
    50,
    table.reduce((most, row) => Math.max(most, row.length), 0),
  );
  return (
    <View>
      <ScrollView horizontal tabIndex={0}>
        <View>
          {table.slice(0, rows).map((row, index) => (
            <View key={index} style={[styles.row, index ? styles.below : null]}>
              {Array.from({ length: columns }, (_, column) => (
                <T key={column} kind={index ? 'body' : 'label'} selectable style={styles.cell}>
                  {row[column] ?? ''}
                </T>
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
      {table.length > rows ? <T kind="small">Only the first {rows} rows are shown.</T> : null}
    </View>
  );
}

function Written({ file, kind }: { file: MessageFile; kind: string }) {
  const { files } = useServices();
  const [text, setText] = useState<string | null>();
  useEffect(() => {
    void files
      .text(file)
      .catch(() => null)
      .then(setText);
  }, [file.id]);
  if (text === undefined) return null;
  if (text === null) return <Without>This file could not be read.</Without>;
  if (kind === 'csv')
    return (
      <ScrollView style={styles.fill} contentContainerStyle={{ padding: 16 }}>
        <Grid table={parseCsv(text, rows + 1)} />
      </ScrollView>
    );
  return (
    <ScrollView style={styles.fill} contentContainerStyle={{ padding: 18, gap: 10 }}>
      {kind === 'md' ? (
        <Markdown text={text.slice(0, shown)} />
      ) : (
        <T selectable>{text.slice(0, shown)}</T>
      )}
      {text.length > shown ? <T kind="small">The rest is not shown here.</T> : null}
    </ScrollView>
  );
}

/** A malformed address in a document must not throw. */
const plain = (url: string) => {
  try {
    return decodeURI(url);
  } catch {
    return url;
  }
};

const Without = ({ children }: { children: ReactNode }) => (
  <View style={[styles.fill, styles.middle]}>
    <T kind="note" style={{ textAlign: 'center' }}>
      {children}
    </T>
  </View>
);

export function Preview({ file, uri }: { file: MessageFile; uri: string }) {
  const kind = fileKind(file.name) ?? '';
  if (isImage(file.name) || (kind === 'heic' && Platform.OS === 'ios'))
    return <Picture name={file.name} uri={uri} />;
  if (['md', 'txt', 'csv'].includes(kind)) return <Written file={file} kind={kind} />;
  if (Platform.OS === 'ios' && ['pdf', 'docx', 'xlsx', 'pptx'].includes(kind))
    return (
      <WebView
        testID="document"
        source={{ uri }}
        style={styles.fill}
        javaScriptEnabled={false}
        // A link outside this list would open in the browser, so the check below refuses instead.
        originWhitelist={['*']}
        onShouldStartLoadWithRequest={(request) =>
          uri.startsWith('file://') && plain(request.url) === plain(uri)
        }
        allowsLinkPreview={false}
        dataDetectorTypes={['none']}
      />
    );
  return <Without>There is no preview for this file on this phone.</Without>;
}

const styles = StyleSheet.create({
  fill: { flex: 1, overflow: 'hidden', backgroundColor: colors.background },
  middle: { alignItems: 'center', justifyContent: 'center', padding: 24 },
  row: { flexDirection: 'row' },
  below: { borderTopWidth: 1, borderTopColor: colors.line },
  cell: { width: 130, paddingVertical: 10, paddingHorizontal: 8 },
});
