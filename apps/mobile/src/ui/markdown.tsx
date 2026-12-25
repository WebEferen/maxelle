import * as WebBrowser from 'expo-web-browser';
import { memo, useMemo } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View, type TextStyle } from 'react-native';
import { hostOf, parseMarkdown, type Block, type Span } from '../logic/markdown';
import { T } from './text';
import { colors, fonts } from './theme';

const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });

/** Plain nested text, so it takes the font of what it stands in. */
function Spans({ of, heading }: { of: Span[]; heading?: true }) {
  return of.map((span, index) => {
    const { href } = span;
    const style: TextStyle = {
      ...(span.bold && !heading ? { fontFamily: fonts.bold } : {}),
      // Manrope has no italic, so the system leans it.
      ...(span.italic ? { fontStyle: 'italic' } : {}),
      ...(span.strike ? { textDecorationLine: 'line-through' } : {}),
      ...(span.code ? { fontFamily: mono, fontSize: 13.5, backgroundColor: colors.raised } : {}),
      ...(href ? { textDecorationLine: 'underline' } : {}),
    };
    return (
      <Text
        key={index}
        style={style}
        {...(href
          ? {
              accessibilityRole: 'link' as const,
              accessibilityHint: 'Opens ' + hostOf(href),
              onPress: () => void WebBrowser.openBrowserAsync(href).catch(() => {}),
            }
          : {})}
      >
        {span.text}
      </Text>
    );
  });
}

const lengthOf = (cell: Span[] = []) => cell.reduce((sum, { text }) => sum + text.length, 0);

/** Short columns stay as wide as their words, long ones wrap. */
function Table({ head, rows }: { head: Span[][]; rows: Span[][][] }) {
  const widths = head.map((title, column) =>
    Math.min(
      250,
      26 + Math.max(lengthOf(title) * 10, ...rows.map((row) => lengthOf(row[column]) * 9), 40),
    ),
  );
  return (
    <ScrollView horizontal tabIndex={0} style={styles.table}>
      <View>
        {[head, ...rows].map((row, index) => (
          <View key={index} style={[{ flexDirection: 'row' }, index ? styles.below : null]}>
            {widths.map((width, column) => (
              <View key={column} style={[styles.cell, { width }]}>
                <T kind={index ? 'body' : 'label'}>
                  <Spans of={row[column] ?? []} />
                </T>
              </View>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function Part({ block }: { block: Block }) {
  if (block.kind === 'rule') return <View style={styles.rule} />;
  if (block.kind === 'code')
    return (
      <ScrollView
        horizontal
        tabIndex={0}
        style={styles.code}
        contentContainerStyle={{ padding: 13 }}
      >
        <T selectable style={{ fontFamily: mono, fontSize: 13, lineHeight: 20 }}>
          {block.text}
        </T>
      </ScrollView>
    );
  if (block.kind === 'table') return <Table {...block} />;
  if (block.kind === 'item')
    return (
      <View style={[styles.item, { paddingLeft: block.depth * 18 }]}>
        <T style={styles.mark}>{block.done === undefined ? block.mark : block.done ? '☑' : '☐'}</T>
        <T selectable style={{ flex: 1 }}>
          <Spans of={block.spans} />
        </T>
      </View>
    );
  if (block.kind === 'heading')
    return (
      <T kind="heading" accessibilityRole="header" selectable style={{ marginTop: 6 }}>
        <Spans of={block.spans} heading />
      </T>
    );
  return (
    <View style={block.kind === 'quote' ? styles.quote : null}>
      <T selectable style={block.kind === 'quote' ? { color: colors.muted } : null}>
        <Spans of={block.spans} />
      </T>
    </View>
  );
}

/** A reply of a model. Its text is data: nothing in it can run, and a link opens only on a tap. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <View style={{ gap: 9 }}>
      {blocks.map((block, index) => (
        <Part key={index} block={block} />
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  rule: { height: 1, marginVertical: 5, backgroundColor: colors.line },
  code: { flexGrow: 0, borderRadius: 14, backgroundColor: colors.field },
  table: { flexGrow: 0, borderRadius: 14, backgroundColor: colors.field },
  cell: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 13, paddingVertical: 8 },
  below: { borderTopWidth: 1, borderTopColor: colors.line },
  item: { flexDirection: 'row', gap: 8 },
  mark: { minWidth: 16, color: colors.muted },
  quote: { paddingLeft: 13, borderLeftWidth: 2, borderLeftColor: colors.edge },
});
