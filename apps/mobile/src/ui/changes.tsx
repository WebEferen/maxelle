import { diffCount, diffLines } from '@maxelle/core';
import { useState } from 'react';
import { View } from 'react-native';
import { Button } from './controls';
import { T } from './text';
import { colors } from './theme';

const most = 80;

/** What the newest version says that the one read before did not, line by line. */
export function Changes({ before, after }: { before: string; after: string }) {
  const [open, setOpen] = useState(false);
  const lines = diffLines(before, after);
  const { added, removed } = diffCount(lines);
  if (!added && !removed)
    return <T kind="note">A new version arrived. Its words are the same as before.</T>;
  const changed = lines.filter((line) => line.kind !== 'same' && line.text.trim());
  return (
    <View style={{ gap: 6 }}>
      <T kind="note" accessibilityLiveRegion="polite">
        {`Changed since you last read it: ${added} ${added === 1 ? 'line' : 'lines'} added, ${removed} removed.`}
      </T>
      <Button
        label={open ? 'Hide the changes' : 'Show what changed'}
        kind="ghost"
        onPress={() => setOpen(!open)}
      />
      {open
        ? changed.slice(0, most).map((line, index) => (
            <T
              key={index}
              selectable
              accessibilityLabel={`${line.kind === 'added' ? 'Added' : 'Removed'}: ${line.text}`}
              style={
                line.kind === 'removed' && {
                  color: colors.muted,
                  textDecorationLine: 'line-through',
                }
              }
            >
              {`${line.kind === 'added' ? '+' : '−'} ${line.text}`}
            </T>
          ))
        : null}
      {open && changed.length > most ? <T kind="small">There are more changes.</T> : null}
    </View>
  );
}
