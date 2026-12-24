import { newId } from '@maxelle/core';
import * as DocumentPicker from 'expo-document-picker';
import { useRouter } from 'expo-router';
import { kindOfName, newKinds } from '../logic/new-documents';
import { useServices } from '../services/context';
import { Notice } from './controls';
import { MenuRow } from './menu-row';
import type { Origin } from './origin';
import { Sheet } from './sheet';
import { T } from './text';
import { useRun } from './use-run';

/** What the plus button of the documents opens: the six kinds, and a file of this phone. */
export function NewDocument({
  origin,
  onClose,
}: {
  origin?: Origin | undefined;
  onClose: () => void;
}) {
  const { documents } = useServices();
  const router = useRouter();
  const { error, run } = useRun();

  const make = (kind: string) => {
    onClose();
    router.push({ pathname: '/documents/[id]', params: { id: newId(), kind } });
  };
  const bring = () =>
    void run(async () => {
      // The sheet stays up while the system picker is over it, or iOS drops the picker.
      const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
      const picked = result.canceled ? undefined : result.assets[0];
      if (!picked) return;
      const id = newId();
      await documents.bring(id, picked);
      onClose();
      router.push({
        pathname: '/documents/[id]',
        params: { id, kind: kindOfName(picked.name)!, imported: '1' },
      });
    });

  return (
    <Sheet origin={origin} onClose={onClose}>
      <T kind="heading" accessibilityRole="header">
        New document
      </T>
      {newKinds.map((kind) => (
        <MenuRow
          key={kind.id}
          icon={kind.icon}
          title={kind.name}
          note={kind.about}
          onPress={() => make(kind.id)}
        />
      ))}
      <MenuRow icon="open" title="Open a file" note="One from this phone" onPress={bring} />
      <Notice text={error} />
    </Sheet>
  );
}
