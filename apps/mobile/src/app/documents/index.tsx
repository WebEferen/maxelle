import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import type { RemoteDocument } from '../../../../../packages/sync/documents';
import { documentKind, sizeText } from '../../logic/office';
import { useCloud, useServices } from '../../services/context';
import { Button, Empty, Notice } from '../../ui/controls';
import { fromPress, type Origin } from '../../ui/origin';
import { PremiumSheet } from '../../ui/plan';
import { Screen } from '../../ui/screen';
import { T } from '../../ui/text';
import { useRun } from '../../ui/use-run';

export default function Documents() {
  const { account } = useServices();
  const { state, plan } = useCloud();
  const router = useRouter();
  const { error, run } = useRun();
  const [list, setList] = useState<{ documents: RemoteDocument[]; untrusted: number }>();
  const [offer, setOffer] = useState<{ origin?: Origin | undefined }>();
  const load = () => run(async () => setList(await account.documents()));
  useEffect(() => {
    if (state === 'on') void load();
    // `run` is new at every drawing, so the list is asked for when the sign-in changes only.
  }, [state]);

  const documents = [...(list?.documents ?? [])].sort((a, b) => a.title.localeCompare(b.title));
  return (
    <Screen back title="Documents">
      {state !== 'on' ? (
        <Empty
          title="Turn on syncing"
          text="Sign in under Settings to read documents from your computers."
        />
      ) : (
        <>
          {plan === 'basic' ? (
            <View style={{ gap: 6 }}>
              <T kind="small">Documents stay on your computers. Premium syncs them.</T>
              <Button
                label="See Premium"
                kind="secondary"
                onPress={(event) => fromPress(event, (origin) => setOffer({ origin }))}
              />
            </View>
          ) : null}
          {documents.map(({ id, title, name, size }) => (
            <Pressable
              key={id}
              accessibilityRole="button"
              accessibilityLabel={`${title}, ${documentKind(name)}, ${sizeText(size)}`}
              onPress={() => router.push(`/documents/${id}`)}
              style={({ pressed }) => [
                { minHeight: 56, justifyContent: 'center' },
                pressed && { opacity: 0.6 },
              ]}
            >
              <T kind="item" numberOfLines={2}>
                {title}
              </T>
              <T kind="small">{`${documentKind(name)} · ${sizeText(size)}`}</T>
            </Pressable>
          ))}
          {list && !documents.length && plan !== 'basic' ? (
            <Empty
              title="No synced documents"
              text="Documents from your computers appear here after they sync."
            />
          ) : null}
          {list?.untrusted ? (
            <Notice text="Some documents could not be checked and are not shown." />
          ) : null}
          <Notice text={error} />
          <Button label="Refresh" kind="ghost" onPress={() => void load()} />
        </>
      )}
      {offer ? <PremiumSheet origin={offer.origin} onClose={() => setOffer(undefined)} /> : null}
    </Screen>
  );
}
