import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import type { RemoteDocument } from '../../../../../packages/sync/documents';
import { documentKind, documentText, opensHere } from '../../logic/office';
import { useCloud, useServices } from '../../services/context';
import { Empty, Notice } from '../../ui/controls';
import { Markdown } from '../../ui/markdown';
import { Screen } from '../../ui/screen';
import { T } from '../../ui/text';
import { useRun } from '../../ui/use-run';

export default function DocumentPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { account } = useServices();
  const { state } = useCloud();
  const { error, run } = useRun();
  const [found, setFound] = useState<RemoteDocument | null>();
  const [text, setText] = useState<string>();
  useEffect(() => {
    if (state !== 'on') return;
    void run(async () => {
      const { documents } = await account.documents();
      const document = documents.find((entry) => entry.id === id);
      setFound(document ?? null);
      if (document && opensHere(document.name))
        setText(documentText(document.name, await account.documentFile(document)));
    });
    // `run` is new at every drawing, so a document is fetched once for its id.
  }, [id, state]);

  const here = found && opensHere(found.name);
  return (
    <Screen back title={found?.title ?? 'Document'}>
      <Notice text={error} />
      {found === null ? (
        <Empty title="This document is gone" text="It is no longer among your synced documents." />
      ) : found && !here ? (
        <Empty
          title={documentKind(found.name)}
          text="This kind of document opens on the computer."
        />
      ) : text !== undefined && found ? (
        <View style={{ gap: 10 }}>
          <T kind="small">To edit it, open it on your computer.</T>
          {found.name.endsWith('.md') ? <Markdown text={text} /> : <T selectable>{text}</T>}
        </View>
      ) : error ? null : (
        <T kind="small" accessibilityLiveRegion="polite">
          Opening…
        </T>
      )}
    </Screen>
  );
}
