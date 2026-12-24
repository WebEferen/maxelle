import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import type { Reading, Sheet } from '../logic/office';
import { drawings, type Picture } from '../logic/scene';
import type { Block, Run } from '../logic/word';
import { Markdown } from './markdown';
import { Chip } from './chip';
import { Grid } from './preview';
import { T } from './text';
import { colors, fonts } from './theme';
import { WebPage } from './web-page';

const shown = 200_000;

const Runs = ({ runs }: { runs: Run[] }) =>
  runs.map((run, index) => (
    <T
      key={index}
      style={[
        run.bold && { fontFamily: fonts.bold },
        run.italic && { fontStyle: 'italic' as const },
      ]}
    >
      {run.text}
    </T>
  ));

function Word({ blocks }: { blocks: Block[] }) {
  return (
    <View style={{ gap: 10 }}>
      {blocks.map((block, index) => {
        if (block.kind === 'table') return <Grid key={index} table={block.rows} />;
        if (block.kind === 'heading')
          return (
            <T
              key={index}
              kind="heading"
              accessibilityRole="header"
              style={{ fontSize: [24, 20, 17][block.level - 1], lineHeight: 30 }}
              selectable
            >
              {block.runs.map((run) => run.text).join('')}
            </T>
          );
        return (
          <View key={index} style={block.kind === 'item' && styles.item}>
            {block.kind === 'item' ? <T>•</T> : null}
            <T selectable style={{ flex: block.kind === 'item' ? 1 : undefined }}>
              <Runs runs={block.runs} />
            </T>
          </View>
        );
      })}
    </View>
  );
}

function Sheets({ sheets }: { sheets: Sheet[] }) {
  const [at, setAt] = useState(0);
  const sheet = sheets[Math.min(at, sheets.length - 1)];
  return (
    <View style={{ gap: 10 }}>
      {sheets.length > 1 ? (
        <View accessibilityRole="tablist" style={styles.tabs}>
          {sheets.map(({ name }, index) => (
            <Chip key={index} label={name} selected={index === at} onPress={() => setAt(index)} />
          ))}
        </View>
      ) : null}
      {sheet?.rows.length ? <Grid table={sheet.rows} /> : <T kind="small">This sheet is empty.</T>}
    </View>
  );
}

interface PageAbout {
  name: string;
  words: string;
  ratio: number;
}

function Drawings({ pages, about }: { pages: string[]; about: PageAbout[] }) {
  return (
    <View style={{ gap: 12 }}>
      {pages.map((page, index) => (
        <View key={index} style={{ gap: 4 }}>
          <View
            accessible
            accessibilityRole="image"
            accessibilityLabel={[about[index]!.name, about[index]!.words]
              .filter(Boolean)
              .join(': ')}
            style={[styles.page, { aspectRatio: about[index]!.ratio }]}
          >
            <SvgXml xml={page} width="100%" height="100%" />
          </View>
          <T kind="small">{about[index]!.name}</T>
        </View>
      ))}
    </View>
  );
}

export function Reader({
  reading,
  title,
  pictures,
}: {
  reading: Reading;
  title: string;
  pictures: readonly Picture[];
}) {
  if (reading.kind === 'word') return <Word blocks={reading.blocks} />;
  if (reading.kind === 'sheets') return <Sheets sheets={reading.sheets} />;
  if (reading.kind === 'web') return <WebPage html={reading.text} title={title} />;
  if (reading.kind === 'scene') {
    const { scene } = reading;
    return (
      <Drawings
        pages={drawings(scene, pictures)}
        about={scene.pages.map((page, index) => ({
          name: scene.kind === 'slides' ? `Slide ${index + 1}` : page.name,
          words: page.items
            .flatMap((item) => (item.type === 'text' && item.text ? [item.text] : []))
            .join('. ')
            .slice(0, 300),
          ratio: page.width / page.height,
        }))}
      />
    );
  }
  return (
    <View style={{ gap: 10 }}>
      {reading.kind === 'markdown' ? (
        <Markdown text={reading.text.slice(0, shown)} />
      ) : (
        <T selectable>{reading.text.slice(0, shown)}</T>
      )}
      {reading.text.length > shown ? <T kind="small">The rest is not shown here.</T> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  item: { flexDirection: 'row', gap: 8, paddingLeft: 4 },
  tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  page: { width: '100%', borderRadius: 10, overflow: 'hidden', backgroundColor: colors.field },
});
