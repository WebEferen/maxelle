import { newestVersion } from '@maxelle/core';
import { useRouter } from 'expo-router';
import { useState, useSyncExternalStore } from 'react';
import { Pressable, View } from 'react-native';
import { aboutText, listed } from '../../logic/document-list';
import { useCloud, useServices, useWorkspace } from '../../services/context';
import { Button, Empty, Field, Notice, Round } from '../../ui/controls';
import { NewDocument } from '../../ui/new-document';
import { fromPress, type Origin } from '../../ui/origin';
import { Screen } from '../../ui/screen';
import { T } from '../../ui/text';
import { useNow } from '../../ui/use-now';
import { useRun } from '../../ui/use-run';

const problems = {
  plan: 'Syncing is not part of your plan.',
  full: 'No room left in your synced copy.',
  busy: 'The service is busy. It tries again.',
  large: 'Too large to sync.',
  failed: 'Not synced yet. It tries again.',
  untrusted: 'The synced copy could not be checked. It was not taken.',
};

export default function Documents() {
  const { documents } = useServices();
  const { state, plan } = useCloud();
  const sync = useSyncExternalStore(documents.subscribe, documents.snapshot, documents.snapshot);
  const workspace = useWorkspace();
  const router = useRouter();
  const now = useNow();
  const { error, run } = useRun();
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState<{ origin?: Origin | undefined }>();
  const syncs = state === 'on' && plan !== 'basic';

  const all = (workspace.documents ?? []).map((document) => {
    const { at, by, file } = newestVersion(document);
    return { id: document.id, title: document.title, name: file.name, at, by };
  });
  const shown = listed(all, workspace.agents, search, now);
  const deleted = workspace.deletedDocuments ?? [];
  const { here, elsewhere } = sync.confirm;
  const held = [...here, ...elsewhere];
  return (
    <Screen
      tabbed
      title="Documents"
      right={
        <Round
          icon="plus"
          label="New document"
          solid
          onPress={(event) => fromPress(event, (origin) => setAdding({ origin }))}
        />
      }
    >
      {all.length ? (
        <Field
          label="Search documents"
          hideLabel
          placeholder="Search documents"
          value={search}
          onChangeText={setSearch}
          autoCorrect={false}
        />
      ) : (
        <Empty
          title="No documents yet"
          text="Make one here, or open a file from this phone. It is kept on this phone."
        >
          <Button label="Make a document" onPress={() => setAdding({})} />
        </Empty>
      )}
      {held.length ? (
        <View style={{ gap: 8 }}>
          <Notice
            text={
              elsewhere.length
                ? `${held.length} documents were deleted on another device.`
                : `You deleted ${held.length} documents. Delete them everywhere?`
            }
          />
          <Button
            label="Delete them"
            kind="secondary"
            onPress={() => void run(() => documents.answer(held, []))}
          />
          <Button
            label="Keep them"
            kind="ghost"
            onPress={() => void run(() => documents.answer([], held))}
          />
        </View>
      ) : null}
      {sync.conflicts.length ? (
        <Notice text="Changed in two places. Both versions are kept, one as a copy." />
      ) : null}
      {shown.map((document) => {
        const problem = sync.problems.get(document.id);
        const about = [aboutText(document, workspace.agents, now), problem && problems[problem]]
          .filter(Boolean)
          .join('. ');
        return (
          <Pressable
            key={document.id}
            accessibilityRole="button"
            accessibilityLabel={`${document.title}, ${about}`}
            onPress={() => router.push(`/documents/${document.id}`)}
            style={({ pressed }) => [
              { minHeight: 56, justifyContent: 'center' },
              pressed && { opacity: 0.6 },
            ]}
          >
            <T kind="item" numberOfLines={2}>
              {document.title}
            </T>
            <T kind="small">{about}</T>
          </Pressable>
        );
      })}
      {all.length && !shown.length ? <T kind="note">Nothing matches that search.</T> : null}
      {syncs ? (
        <>
          {sync.missing.length ? (
            <Button
              label="Download missing documents"
              kind="secondary"
              onPress={() => void run(() => documents.download(sync.missing))}
            />
          ) : null}
          <Notice text={sync.error} />
          <Button
            label={sync.syncing ? 'Syncing' : 'Sync now'}
            kind="ghost"
            disabled={sync.syncing}
            onPress={() => void run(() => documents.sync(true))}
          />
        </>
      ) : null}
      {deleted.length ? (
        <View style={{ gap: 8 }}>
          <T kind="heading" accessibilityRole="header">
            Recently deleted
          </T>
          {deleted.map(({ document, until }) => {
            const days = Math.max(1, Math.ceil((Date.parse(until) - now.getTime()) / 86_400_000));
            return (
              <View key={document.id}>
                <T kind="item" numberOfLines={1}>
                  {document.title}
                </T>
                <T kind="small">{`Goes for good in ${days} ${days === 1 ? 'day' : 'days'}`}</T>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Button
                    label="Restore"
                    hint={document.title}
                    kind="ghost"
                    onPress={() => void run(() => documents.restore(document.id))}
                  />
                  <Button
                    label="Delete for good"
                    hint={document.title}
                    kind="ghost"
                    onPress={() => void run(() => documents.purge(document.id))}
                  />
                </View>
              </View>
            );
          })}
        </View>
      ) : null}
      <Notice text={error} />
      {adding ? <NewDocument origin={adding.origin} onClose={() => setAdding(undefined)} /> : null}
    </Screen>
  );
}
