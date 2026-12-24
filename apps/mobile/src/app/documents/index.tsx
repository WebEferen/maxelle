import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable } from 'react-native';
import type { RemoteDocument } from '../../../../../packages/sync/documents';
import { aboutText, listed } from '../../logic/document-list';
import { useCloud, useServices, useWorkspace } from '../../services/context';
import { Button, Empty, Field, Notice } from '../../ui/controls';
import { Screen } from '../../ui/screen';
import { Shimmer } from '../../ui/shimmer';
import { T } from '../../ui/text';
import { useRun } from '../../ui/use-run';

export default function Documents() {
  const { account } = useServices();
  const { state, plan } = useCloud();
  const { agents } = useWorkspace();
  const router = useRouter();
  const { error, run } = useRun();
  const [list, setList] = useState<{ documents: RemoteDocument[]; untrusted: number }>();
  const [search, setSearch] = useState('');
  const load = () => run(async () => setList(await account.documents()));
  const syncs = state === 'on' && plan !== 'basic';
  useEffect(() => {
    if (syncs) void load();
    // `run` is new at every drawing, so the list is asked for when the sign-in changes only.
  }, [syncs]);

  const documents = listed(list?.documents ?? [], agents, search);
  return (
    <Screen back title="Documents">
      {state !== 'on' ? (
        <Empty
          title="Turn on syncing"
          text="Sign in under Settings to read documents from your computers."
        />
      ) : plan === 'basic' ? (
        <Empty
          title="Your documents are on your computers"
          text="This phone shows documents that are synced, and yours are not."
        />
      ) : (
        <>
          {list?.documents.length ? (
            <Field
              label="Search documents"
              hideLabel
              placeholder="Search documents"
              value={search}
              onChangeText={setSearch}
              autoCorrect={false}
            />
          ) : null}
          {documents.map((document) => (
            <Pressable
              key={document.id}
              accessibilityRole="button"
              onPress={() => router.push(`/documents/${document.id}`)}
              style={({ pressed }) => [
                { minHeight: 56, justifyContent: 'center' },
                pressed && { opacity: 0.6 },
              ]}
            >
              <T kind="item" numberOfLines={2}>
                {document.title}
              </T>
              <T kind="small">{aboutText(document, agents)}</T>
            </Pressable>
          ))}
          {list === undefined && !error ? <Shimmer label="Loading documents" /> : null}
          {list && !list.documents.length ? (
            <Empty
              title="No synced documents"
              text="Documents from your computers appear here after they sync."
            />
          ) : null}
          {list?.documents.length && !documents.length ? (
            <T kind="note">Nothing matches that search.</T>
          ) : null}
          {list?.untrusted ? (
            <Notice text="Some documents could not be checked and are not shown." />
          ) : null}
          <Notice text={error} />
          <Button label="Refresh" kind="ghost" onPress={() => void load()} />
        </>
      )}
    </Screen>
  );
}
