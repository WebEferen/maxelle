import { useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { RemoteDocument } from '../../../../../packages/sync/documents';
import { aboutText } from '../../logic/document-list';
import { documentWords, ending, readDocument, type Reading } from '../../logic/office';
import { base64, drawings, drawingsPage, type Picture } from '../../logic/scene';
import { useCloud, useServices, useWorkspace } from '../../services/context';
import { Changes } from '../../ui/changes';
import { Button, Empty, Line, Notice } from '../../ui/controls';
import { DocumentAsk } from '../../ui/document-ask';
import { Reader } from '../../ui/reader';
import { Screen } from '../../ui/screen';
import { Shimmer } from '../../ui/shimmer';
import { T } from '../../ui/text';
import { useRun } from '../../ui/use-run';

/** How long a new version is looked for after the computer finished. */
const waits = 2 * 60_000;

interface Opened {
  n: number;
  reading: Reading;
  data: Uint8Array;
  pictures: Picture[];
  anonymised: boolean;
  words: string;
  before: string | undefined;
}

export default function DocumentPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { account, files } = useServices();
  const { state } = useCloud();
  const { agents, rooms } = useWorkspace();
  const { error, run } = useRun();
  const [found, setFound] = useState<RemoteDocument | null>();
  const [opened, setOpened] = useState<Opened>();
  const [round, setRound] = useState(0);
  const until = useRef(0);
  const read = useRef(0);

  const asked = useMemo(
    () =>
      rooms
        .flatMap((room) => room.messages.map((message) => ({ roomId: room.id, message })))
        .filter(({ message }) => message.ask?.document === id)
        .sort((a, b) => a.message.ask!.at.localeCompare(b.message.ask!.at))
        .at(-1),
    [rooms, id],
  );
  const pending =
    asked?.message.ask?.state === 'waiting' || asked?.message.ask?.state === 'working';

  useEffect(() => {
    if (state !== 'on') return;
    void run(async () => {
      const { documents } = await account.documents();
      const document = documents.find((entry) => entry.id === id);
      setFound(document ?? null);
      if (!document || document.n === read.current) return;
      const file = await account.documentFile(document);
      const reading = readDocument(document.name, file.main);
      const words = documentWords(reading);
      const before = await account.documentRead(document.id, document.n, words);
      if (read.current) until.current = 0;
      read.current = document.n;
      setOpened({
        n: document.n,
        reading,
        data: file.main,
        pictures: file.images,
        anonymised: file.anonymised,
        words,
        before,
      });
    });
    // `run` is new at every drawing, so it is fetched when something could have changed.
  }, [id, state, round]);

  useEffect(() => {
    if (pending) until.current = Number.MAX_SAFE_INTEGER;
    else if (until.current === Number.MAX_SAFE_INTEGER) until.current = Date.now() + waits;
    const look = setInterval(() => {
      if (Date.now() < until.current) setRound((value) => value + 1);
    }, 6000);
    return () => clearInterval(look);
  }, [pending]);

  async function share() {
    if (!found || !opened) return;
    const title = found.title.replace(/[\\/:*?"<>|]/g, '-').trim() || 'Document';
    const { reading } = opened;
    const data =
      reading.kind === 'scene'
        ? new TextEncoder().encode(
            drawingsPage(found.title, drawings(reading.scene, opened.pictures)),
          )
        : opened.data;
    const file = {
      id: files.id(),
      name: `${title}.${reading.kind === 'scene' ? 'html' : ending(found.name)}`,
      size: data.length,
    };
    await files.write(file, base64(data));
    try {
      await files.share(file);
    } finally {
      files.remove([file.id]);
    }
  }

  return (
    <Screen back title={found?.title ?? 'Document'}>
      <Notice text={error} />
      {state !== 'on' ? (
        <Empty
          title="Turn on syncing"
          text="Sign in under Settings to read documents from your computers."
        />
      ) : found === null ? (
        <Empty title="This document is gone" text="It is no longer among your synced documents." />
      ) : found && opened ? (
        <>
          <T kind="small">{aboutText(found, agents)}</T>
          {opened.anonymised ? (
            <T kind="note">
              Personal details are hidden in this copy. The real values are on your computer.
            </T>
          ) : null}
          {opened.before === undefined ? null : (
            <Changes key={opened.n} before={opened.before} after={opened.words} />
          )}
          <Reader
            key={opened.n}
            reading={opened.reading}
            title={found.title}
            pictures={opened.pictures}
          />
          <Button label="Share or save" kind="secondary" onPress={() => void run(share)} />
          <Line />
          <DocumentAsk document={found} agents={agents} preferred={found.by ?? ''} asked={asked} />
        </>
      ) : error ? null : (
        <Shimmer label="Opening the document" lines={8} />
      )}
    </Screen>
  );
}
