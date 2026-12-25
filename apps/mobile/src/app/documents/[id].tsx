import { fileName, newestVersion } from '@maxelle/core';
import { useLocalSearchParams, useNavigation, usePreventRemove, useRouter } from 'expo-router';
import { Stack } from 'expo-router/stack';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState, View } from 'react-native';
import { aboutText } from '../../logic/document-list';
import { fromBase64 } from '../../logic/document-store';
import type { FromEditor } from '../../logic/editor-bridge';
import { kindOfName, newKinds } from '../../logic/new-documents';
import { documentWords, readDocument } from '../../logic/office';
import { useCloud, useServices, useWorkspace } from '../../services/context';
import { Changes } from '../../ui/changes';
import { Button, Empty, Field, Notice, Round } from '../../ui/controls';
import { DocumentAsk } from '../../ui/document-ask';
import { EditorView, type EditorHandle } from '../../ui/editor-view';
import { MenuRow } from '../../ui/menu-row';
import { Screen } from '../../ui/screen';
import { Sheet } from '../../ui/sheet';
import { T } from '../../ui/text';
import { useRun } from '../../ui/use-run';

/** How long a new version is looked for after the computer finished. */
const waits = 2 * 60_000;
/** A page that does not answer does not hold the person on the screen. */
const flushMs = 4000;

const titles = {
  menu: 'Document options',
  ask: 'Ask an agent',
  rename: 'Rename',
  delete: 'Delete',
  export: 'Export',
} as const;

export default function DocumentPage() {
  const params = useLocalSearchParams<{ id: string; kind?: string; imported?: string }>();
  const { account, documents, files } = useServices();
  const { state, plan } = useCloud();
  const { agents, rooms, profile, documents: kept } = useWorkspace();
  const router = useRouter();
  const navigation = useNavigation();
  const { error, run } = useRun();

  // It moves to a copy when the document became something else while it was written in.
  const [id, setId] = useState(params.id);
  const document = kept?.find((entry) => entry.id === id);
  const version = document && newestVersion(document);
  const [wanted] = useState(() => params.kind);
  const kind = newKinds.find(
    (entry) => entry.id === (version ? kindOfName(version.file.name) : wanted),
  );
  const brought = documents.brought(params.id);
  const title =
    document?.title ??
    brought?.name.replace(/\.[^.]+$/, '') ??
    `Untitled ${kind?.name.toLowerCase() ?? 'document'}`;

  const editor = useRef<EditorHandle>(null);
  const [options, setOptions] = useState<keyof typeof titles>();
  const [named, setNamed] = useState('');
  const [failed, setFailed] = useState('');
  const [copied, setCopied] = useState(false);
  const [before, setBefore] = useState<{ before: string; after: string; file: string }>();
  const [opened, setOpened] = useState(false);
  /** The document is known here and its file is still on the way. */
  const [arriving, setArriving] = useState(false);
  const [choices, setChoices] = useState<{ id: string; label: string }[]>([]);
  /** The label of the export being made. */
  const [exporting, setExporting] = useState('');
  const [exportFailed, setExportFailed] = useState('');
  const now = useRef({ id, title, kind, document });
  now.current = { id, title, kind, document };

  /** The file the page holds, and what of its writing is not kept yet. */
  const base = useRef<string>(undefined);
  const writes = useRef({ dirty: false, count: 0, saving: 0, wrote: false });
  const queue = useRef<Promise<void>>(Promise.resolve());
  const flushed = useRef<(() => void)[]>([]);
  const ready = useRef(false);
  const [unsaved, setUnsaved] = useState(false);

  function mark(dirty: boolean) {
    writes.current.dirty = dirty;
    setUnsaved(dirty);
    documents.writing(now.current.id, dirty);
  }

  async function load() {
    const { document, kind, id } = now.current;
    if (!kind) return;
    let name = '';
    let data: string | null = null;
    let images: { id: string; name: string; data: string }[] = [];
    let importing = false;
    if (document) {
      const late = setTimeout(() => setArriving(true), 400);
      await (state === 'on' && plan !== 'basic'
        ? documents.arrive(id, () => documents.download([id]))
        : undefined);
      clearTimeout(late);
      setArriving(false);
      const held = await documents.content(id);
      ({ data, images } = held);
      name = held.file.name;
      base.current = held.file.id;
      try {
        const words = documentWords(readDocument(name, fromBase64(data)));
        const at = Date.parse(newestVersion(document).at) || 0;
        const earlier = await account.documentRead(id, at, words);
        setBefore(
          earlier === undefined ? undefined : { before: earlier, after: words, file: held.file.id },
        );
      } catch {
        // Words that cannot be read only mean nothing is said about what changed.
        setBefore(undefined);
      }
    } else if (brought) {
      ({ name, data } = brought);
      importing = true;
    } else if (params.imported) {
      throw new Error('This file is no longer here. Open it again.');
    }
    editor.current?.send({
      type: 'open',
      kind: kind.id,
      name,
      data,
      images,
      importing,
      author: profile.name || 'Me',
    });
  }

  function received(message: FromEditor) {
    if (message.type === 'ready') {
      ready.current = true;
      // A page that starts again has lost the export it was making.
      if (exporting) {
        setExporting('');
        setExportFailed('The export failed. Try again.');
      }
      void load().catch((reason: unknown) =>
        setFailed(reason instanceof Error ? reason.message : 'The document could not be opened.'),
      );
    } else if (message.type === 'opened') {
      setFailed('');
      setOpened(true);
      setChoices(message.choices);
    } else if (message.type === 'exported') {
      setExporting('');
      void run(() => share(message.name, message.data));
    } else if (message.type === 'export-failed') {
      setExporting('');
      setExportFailed(`The export failed. ${message.message}`);
    } else if (message.type === 'dirty') {
      writes.current.count++;
      mark(true);
    } else if (message.type === 'saved') {
      const { count } = writes.current;
      writes.current.saving++;
      mark(true);
      queue.current = queue.current.then(async () => {
        const { id: from, title } = now.current;
        try {
          const result = await documents.save(from, {
            data: message.data,
            ending: message.ending,
            images: message.images,
            base: base.current,
            title,
          });
          base.current = result.file;
          writes.current.wrote = true;
          if (result.id !== from) {
            documents.writing(from, false);
            now.current.id = result.id;
            setId(result.id);
            setCopied(true);
          }
          writes.current.saving--;
          if (writes.current.count === count && !writes.current.saving) mark(false);
          setFailed('');
        } catch (reason) {
          writes.current.saving--;
          setFailed(reason instanceof Error ? reason.message : 'The document was not saved.');
        }
      });
    } else if (message.type === 'flushed') {
      void queue.current.then(() => flushed.current.splice(0).forEach((done) => done()));
    } else {
      setFailed(message.message);
    }
  }

  /** Everything written so far is kept when this settles. */
  function flush(): Promise<void> {
    if (!ready.current) return queue.current;
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, flushMs);
      flushed.current.push(done);
      editor.current?.send({ type: 'flush' });
    });
  }

  usePreventRemove(unsaved, ({ data }) => {
    void flush().then(() => navigation.dispatch(data.action));
  });
  useEffect(() => {
    const away = AppState.addEventListener('change', (next) => {
      if (next !== 'active') void flush();
    });
    return () => away.remove();
  }, []);

  useEffect(
    () => () => {
      const { id, document } = now.current;
      documents.writing(id, false);
      if (!writes.current.wrote || !document) return;
      // What the person wrote themselves is not shown to them as a change.
      void documents
        .content(id)
        .then(({ file, data }) =>
          account.documentRead(
            id,
            Date.now(),
            documentWords(readDocument(file.name, fromBase64(data))),
            true,
          ),
        )
        .catch(() => {});
    },
    [],
  );

  // Another device changed it while it was open and nothing here waits to be kept.
  const file = version?.file.id;
  useEffect(() => {
    if (!file || !base.current || file === base.current) return;
    if (writes.current.dirty || writes.current.saving) return;
    void load().catch(() => {});
  }, [file]);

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
  const syncs = state === 'on' && plan !== 'basic';
  const until = useRef(0);
  useEffect(() => {
    if (pending) until.current = Number.MAX_SAFE_INTEGER;
    else if (until.current === Number.MAX_SAFE_INTEGER) until.current = Date.now() + waits;
    const look = setInterval(() => {
      if (Date.now() < until.current) void documents.sync();
    }, 6000);
    return () => clearInterval(look);
  }, [pending]);

  function exportAs(choice: { id: string; label: string }) {
    setOptions(undefined);
    setExportFailed('');
    setExporting(choice.label);
    editor.current?.send({ type: 'export', format: choice.id, title: now.current.title });
  }

  async function share(name: string, data: string) {
    const out = { id: files.id(), name: fileName(name), size: fromBase64(data).length };
    await files.write(out, data);
    try {
      await files.share(out);
    } finally {
      files.remove([out.id]);
    }
  }

  const leave = () => (router.canGoBack() ? router.back() : router.replace('/documents'));
  const gone = !document && (!wanted || opened);

  return (
    <Screen
      back
      fill
      title={title}
      right={
        document ? (
          <Round
            icon="more"
            label="Document options"
            plain
            onPress={() => {
              void flush();
              setNamed(document.title);
              setOptions('menu');
            }}
          />
        ) : null
      }
    >
      {/* A swipe from the edge would leave without the last words, and belongs to the canvas. */}
      <Stack.Screen options={{ gestureEnabled: false }} />
      {gone || !kind ? (
        <Empty title="This document is gone" text="It is no longer among your documents." />
      ) : (
        <>
          <View style={{ paddingHorizontal: 20, gap: 4 }}>
            <Notice text={failed || error || exportFailed} />
            {arriving ? (
              <T kind="note" accessibilityRole="alert">
                Getting this document…
              </T>
            ) : null}
            {exporting ? (
              <T kind="note" accessibilityRole="alert">{`Making the ${exporting}…`}</T>
            ) : null}
            {copied ? (
              <Notice text="This changed on another device. Your writing is kept in a copy." />
            ) : null}
            {document?.anonymised ? (
              <T kind="note">
                Personal details are hidden in this copy. The real values are on your computer.
              </T>
            ) : null}
            {before && before.file === file ? (
              <Changes key={before.file} before={before.before} after={before.after} />
            ) : null}
          </View>
          <EditorView ref={editor} title={title} onMessage={received} />
        </>
      )}
      {options && document ? (
        <Sheet onClose={() => setOptions(undefined)}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            {options === 'menu' ? null : (
              <Round
                icon="left"
                label="Back to the menu"
                plain
                onPress={() => setOptions('menu')}
              />
            )}
            <T kind="heading" accessibilityRole="header">
              {titles[options]}
            </T>
          </View>
          {options === 'menu' ? (
            <>
              <T kind="small">
                {aboutText({ name: version!.file.name, at: version!.at, by: version!.by }, agents)}
              </T>
              <MenuRow icon="chats" title="Ask an agent" next onPress={() => setOptions('ask')} />
              <MenuRow icon="edit" title="Rename" next onPress={() => setOptions('rename')} />
              {choices.length && !exporting ? (
                <MenuRow icon="send" title="Export" next onPress={() => setOptions('export')} />
              ) : null}
              <MenuRow icon="close" title="Delete" next onPress={() => setOptions('delete')} />
            </>
          ) : options === 'export' ? (
            choices.map((choice) => (
              <MenuRow
                key={choice.id}
                icon="send"
                title={choice.label}
                onPress={() => exportAs(choice)}
              />
            ))
          ) : options === 'ask' ? (
            syncs ? (
              <DocumentAsk
                document={document}
                agents={agents}
                preferred={version!.by}
                asked={asked}
              />
            ) : (
              <T kind="note">
                Your computer can change a document once it syncs. This one stays on this phone.
              </T>
            )
          ) : options === 'rename' ? (
            <>
              <Field
                label="Title"
                value={named}
                onChangeText={setNamed}
                maxLength={120}
                autoFocus
              />
              <Button
                label="Save the title"
                disabled={!named.trim()}
                onPress={() => {
                  setOptions(undefined);
                  void run(() => documents.rename(document.id, named));
                }}
              />
            </>
          ) : (
            <>
              <T kind="note">
                {`"${document.title}" moves to Recently deleted and goes for good after 30 days. If it is synced, your other devices do the same.`}
              </T>
              <Button
                label="Delete this document"
                onPress={() => {
                  setOptions(undefined);
                  mark(false);
                  void run(async () => {
                    await documents.remove(document.id);
                    leave();
                  });
                }}
              />
              <Button label="Cancel" kind="ghost" onPress={() => setOptions('menu')} />
            </>
          )}
        </Sheet>
      ) : null}
    </Screen>
  );
}
