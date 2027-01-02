import {
  acceptPlan,
  cloudCan,
  markRoomRead,
  planStands,
  projectOfRoom,
  undoPlan,
  type Message,
  type Room,
  mentionSpans,
  openQuestions,
  type ChatMention,
} from '@maxelle/core';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import {
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type ScrollViewInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  useCloud,
  useComputers,
  useReplies,
  useServices,
  useWorkspace,
} from '../../services/context';
import type { Picked } from '../../logic/attachments';
import { waitingOff } from '../../logic/presence';
import { dayLabel, daysText } from '../../logic/views';
import { ActCard, ControlCard, QuestionCard } from '../../ui/act-card';
import { AutomationCard } from '../../ui/automation-card';
import { Attached } from '../../ui/attached';
import { ChatMenu, type ChatPage } from '../../ui/chat-menu';
import { Composer } from '../../ui/composer';
import { ConsentCard } from '../../ui/consent-card';
import { Button, Card, Empty, Line, Notice, Round } from '../../ui/controls';
import { FileRow } from '../../ui/file-row';
import { useKeyboardOpen } from '../../ui/floating';
import { useReducedMotion } from '../../ui/frame';
import { Icon } from '../../ui/icon';
import { KeyboardRoom } from '../../ui/keyboard-room';
import { Markdown } from '../../ui/markdown';
import { NearbyCard } from '../../ui/nearby-card';
import { PermitCard } from '../../ui/permit-card';
import { fromPress, type Origin } from '../../ui/origin';
import { Face } from '../../ui/portrait';
import { FolderWork, Sources } from '../../ui/reply-extras';
import { TaskList } from '../../ui/task-list';
import { TeamRunCard } from '../../ui/team-run';
import { T } from '../../ui/text';
import { colors } from '../../ui/theme';
import { prepared } from '../../logic/projects';
import { useNow } from '../../ui/use-now';
import { useSay } from '../../ui/use-say';

export default function Chat() {
  const {
    id,
    agent: asked,
    about,
  } = useLocalSearchParams<{ id: string; agent?: string; about?: string }>();
  const workspace = useWorkspace();
  const { store, replier, answer, stopTeam, goOnTeam, endTeam } = useServices();
  const replies = useReplies();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const say = useSay();
  const scroll = useRef<ScrollViewInstance>(null);
  const keyboard = useKeyboardOpen();
  const [composer, setComposer] = useState(0);
  const [menu, setMenu] = useState<{ page: ChatPage; origin?: Origin | undefined }>();
  const show = (page: ChatPage) => (event: GestureResponderEvent) =>
    fromPress(event, (origin) => setMenu({ page, origin }));

  const room = workspace.rooms.find((entry) => entry.id === id);
  const fresh = id === 'new';
  const { replying, trouble, consent } = (room && replies[room.id]) || {};
  const agentOf = (agentId: string) => workspace.agents.find((entry) => entry.id === agentId);
  const members = room
    ? room.agentIds.flatMap((agentId) => agentOf(agentId) ?? [])
    : [agentOf(asked ?? 'maxelle') ?? workspace.agents[0]].flatMap((entry) => entry ?? []);
  const count = room?.messages.length ?? 0;
  const first = room && !count && about ? prepared(workspace, room.id, about) : undefined;
  const [earlier] = useState(() => new Set(room?.messages.map((message) => message.id)));

  useEffect(() => {
    if (room) void store.update((next) => markRoomRead(next, room.id)).catch(() => {});
  }, [room?.id, count]);

  const { view } = useServices();
  useFocusEffect(
    useCallback(() => {
      view(id);
      return () => view('');
    }, [view, id]),
  );

  // A new conversation replaces this screen, so going back does not return to an empty one.
  const send = (text: string, files: Picked[], mentions: ChatMention[]) =>
    say(fresh ? '' : id, text, asked, fresh, files, mentions);

  if (!room && !fresh)
    return (
      <View role="main" style={[styles.screen, { paddingTop: insets.top }]}>
        <Empty title="This conversation is gone" text="It may have been removed on another device.">
          <Button label="Back to chats" onPress={() => router.replace('/chats')} />
        </Empty>
      </View>
    );

  return (
    <KeyboardRoom role="main" style={[styles.screen, { paddingTop: insets.top + 8 }]}>
      <View style={styles.header}>
        <Round
          icon="left"
          label="Back to chats"
          plain
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/chats'))}
        />
        <Face agent={members[0]} size={38} />
        {/* The title is a shortcut; the button beside it says what it does. */}
        <Pressable
          accessible={false}
          onPress={(event) => room && show('rename')(event)}
          style={{ flex: 1, minHeight: 44, justifyContent: 'center' }}
        >
          <T kind="heading" accessibilityRole="header" numberOfLines={1}>
            {room?.title ?? 'New conversation'}
          </T>
          <T kind="small" numberOfLines={1}>
            {members.map((member) => member.name).join(' and ')}
          </T>
        </Pressable>
        {keyboard ? (
          <Button label="Done" kind="ghost" hint="Hides the keyboard" onPress={Keyboard.dismiss} />
        ) : null}
        {room ? (
          <Round icon="more" label="Conversation options" plain onPress={show('menu')} />
        ) : null}
      </View>
      {room && menu ? (
        <ChatMenu
          room={room}
          start={menu.page}
          origin={menu.origin}
          onClose={() => setMenu(undefined)}
          onDeleted={() => router.replace('/chats')}
        />
      ) : null}
      <View style={{ flex: 1 }}>
        <ScrollView
          ref={scroll}
          style={{ flex: 1 }}
          contentContainerStyle={[styles.thread, { paddingBottom: composer + 12 }]}
          scrollIndicatorInsets={{ bottom: composer }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: !reduced })}
        >
          {/* A tap beside the messages puts the keyboard away. */}
          <Pressable
            accessible={false}
            onPress={Keyboard.dismiss}
            style={StyleSheet.absoluteFill}
          />
          {!count ? (
            <Empty
              title={`Talk to ${members[0]?.name ?? 'your team'}`}
              text="Ask for anything. Write @ and a name to bring in another agent."
            />
          ) : null}
          {room?.messages.map((message, index) => (
            <Bubble
              key={message.id}
              roomId={room.id}
              message={message}
              arrived={!earlier.has(message.id)}
              named={
                message.role === 'assistant' &&
                (room.agentIds.length > 1 || room.messages[index - 1]?.role !== 'assistant')
              }
            />
          ))}
          {room?.list ? <TaskList list={room.list} /> : null}
          {room?.team?.state === 'done' ? (
            <TeamRunCard
              room={room}
              agents={workspace.agents}
              onStop={() => void stopTeam(room.id).catch(() => {})}
              onGoOn={() => void goOnTeam(room.id).catch(() => {})}
              onEnd={() => void endTeam(room.id).catch(() => {})}
            />
          ) : null}
          {openQuestions(workspace)
            .filter((question) => question.roomId === room?.id)
            .map((question) => (
              <QuestionCard
                key={question.id}
                question={question}
                agent={members.find((member) => member?.id === question.agentId)?.name ?? ''}
              />
            ))}
          {replying?.map((reply) => (
            <View key={reply.key} style={{ gap: 8 }}>
              <Speaker agentId={reply.agentId} />
              {reply.draft ? (
                <Markdown text={reply.draft} />
              ) : (
                <T kind="note" accessibilityLiveRegion="polite">
                  Thinking…
                </T>
              )}
            </View>
          ))}
          {room ? <Waiting room={room} /> : null}
          {consent && room ? <ConsentCard roomId={room.id} declined={consent.declined} /> : null}
          {trouble && room ? (
            <View style={{ gap: 8, alignItems: 'flex-start' }}>
              <Notice text={trouble.text} />
              {trouble.needsSetup ? (
                <Button
                  label="Open Settings"
                  kind="secondary"
                  onPress={() => router.push('/settings')}
                />
              ) : null}
              {trouble.agentIds.length ? (
                <Button
                  label="Try again"
                  kind="secondary"
                  onPress={() => void answer(room.id, trouble.agentIds)}
                />
              ) : null}
            </View>
          ) : null}
        </ScrollView>
        <View
          pointerEvents="box-none"
          onLayout={({ nativeEvent }) => setComposer(nativeEvent.layout.height)}
          style={[styles.composer, { paddingBottom: keyboard ? 8 : insets.bottom + 10 }]}
        >
          {room?.team && room.team.state !== 'done' ? (
            <TeamRunCard
              room={room}
              agents={workspace.agents}
              onStop={() => void stopTeam(room.id).catch(() => {})}
              onGoOn={() => void goOnTeam(room.id).catch(() => {})}
              onEnd={() => void endTeam(room.id).catch(() => {})}
            />
          ) : null}
          <Composer
            placeholder="Message"
            roomId={room?.id ?? ''}
            initial={first}
            members={members.map((member) => member.id)}
            onSend={send}
            {...(replying && room ? { onStop: () => replier.stop(room.id) } : {})}
          />
        </View>
      </View>
    </KeyboardRoom>
  );
}

/** The text of the person, with the agents and chats it names set apart. */
function Named({ text, mentions }: { text: string; mentions: readonly ChatMention[] }) {
  const { agents } = useWorkspace();
  const chats = mentions.map(({ title }) => title);
  const spans = mentionSpans(text, chats, '#');
  for (const span of mentionSpans(
    text,
    agents.map(({ name }) => name),
  ))
    if (!spans.some(({ start, end }) => span.start < end && start < span.end)) spans.push(span);
  spans.sort((a, b) => a.start - b.start);
  return [...spans, { start: text.length, end: text.length }].map((span, index) => (
    <Fragment key={span.start}>
      {text.slice(spans[index - 1]?.end ?? 0, span.start)}
      {span.end > span.start ? (
        <T style={styles.named}>{text.slice(span.start, span.end)}</T>
      ) : null}
    </Fragment>
  ));
}

/** What happens to the last question while a computer has it. */
function Waiting({ room }: { room: Room }) {
  const { answer, withdraw } = useServices();
  const { billing, work } = useCloud();
  const models = billing?.models;
  const workspace = useWorkspace();
  const now = useNow();
  const { all, list } = useComputers();
  const off = all === 'off';
  const router = useRouter();
  const asked = room.messages.findLast((message) => message.role === 'user');
  const ask = asked?.ask;
  if (!asked || !ask) return null;
  const slow = ask.state === 'waiting' && now.getTime() - Date.parse(ask.at) > 90_000;
  const failed = ask.state === 'failed';
  const inCloud = !!work?.on && !ask.computer && cloudCan(workspace, ask.agentIds);
  const by = ask.state === 'working' ? ask.by?.id : undefined;
  const seen = by !== undefined && list.some(({ id, state }) => id === by && state === 'on');
  return (
    <View style={{ gap: 8, alignItems: 'flex-start' }}>
      {failed ? (
        <Notice text={ask.error ?? 'The computer could not answer.'} />
      ) : (
        <T kind="note" accessibilityLiveRegion="polite">
          {ask.state === 'working'
            ? `Working on ${ask.by?.name ?? 'your computer'}…`
            : off
              ? waitingOff(inCloud)
              : slow
                ? inCloud
                  ? 'There is no answer yet. Your message waits for your computer or for Maxelle in the cloud.'
                  : 'Your computer has not answered yet. Open Maxelle there. Your message waits.'
                : inCloud
                  ? 'Waiting for your computer, or for Maxelle in the cloud…'
                  : 'Waiting for your computer…'}
        </T>
      )}
      {seen ? (
        <Button
          label="See what it does"
          kind="secondary"
          onPress={() => router.push(`/watch/${encodeURIComponent(by)}`)}
        />
      ) : null}
      {failed || slow ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {failed ? (
            <Button
              label="Try again"
              kind="secondary"
              onPress={() => void answer(room.id, ask.agentIds)}
            />
          ) : null}
          {models && !projectOfRoom(workspace, room.id) ? (
            <Button
              label="Answer on this phone"
              kind="secondary"
              onPress={() => void answer(room.id, ask.agentIds, true)}
            />
          ) : null}
          <Button label="Stop waiting" kind="ghost" onPress={() => void withdraw(asked.id)} />
        </View>
      ) : null}
    </View>
  );
}

function Speaker({ agentId }: { agentId: string }) {
  const agent = useWorkspace().agents.find((entry) => entry.id === agentId);
  return (
    <View style={styles.speaker}>
      <Face agent={agent} size={30} />
      <T kind="label" style={{ color: colors.inkSoft }}>
        {agent?.name ?? 'Agent'}
      </T>
    </View>
  );
}

function Bubble({
  roomId,
  message,
  named,
  arrived,
}: {
  roomId: string;
  message: Message;
  named: boolean;
  arrived: boolean;
}) {
  const workspace = useWorkspace();
  const { store } = useServices();
  const now = useNow();
  if (message.role === 'user')
    return (
      <>
        {message.files?.length ? <Attached files={message.files} /> : null}
        {message.text ? (
          <View accessible accessibilityLabel={'You: ' + message.text} style={styles.mine}>
            <T style={{ color: colors.inverse }}>
              <Named text={message.text} mentions={message.mentions ?? []} />
            </T>
          </View>
        ) : null}
      </>
    );
  const { plan } = message;
  return (
    <View style={{ gap: 10 }}>
      {named ? <Speaker agentId={message.agentId} /> : null}
      {message.from ? <T kind="small">{'From #' + message.from.title}</T> : null}
      <FolderWork message={message} />
      <Markdown text={message.text} />
      <Sources message={message} />
      {message.post ? (
        <T kind="small">
          {message.post.state === 'sent'
            ? 'Sent to #' + message.post.title
            : message.post.state === 'asked'
              ? 'A message for #' + message.post.title + ' waits on your computer.'
              : 'Not sent.'}
        </T>
      ) : null}
      {message.files?.map((file) => (
        <FileRow key={file.id} file={file} />
      ))}
      {message.nearby ? <NearbyCard roomId={roomId} message={message} arrived={arrived} /> : null}
      {message.act ? <ActCard roomId={roomId} message={message} /> : null}
      {message.control ? (
        <ControlCard
          roomId={roomId}
          message={message}
          control={message.control}
          agent={workspace.agents.find(({ id }) => id === message.agentId)?.name ?? 'This agent'}
        />
      ) : null}
      {message.permit && !message.control ? <PermitCard roomId={roomId} message={message} /> : null}
      {message.provider?.state === 'asked' ? (
        <T kind="small">Open this chat on your computer to add {message.provider.name}.</T>
      ) : null}
      {message.automation ? <AutomationCard roomId={roomId} message={message} /> : null}
      {plan?.items.length ? (
        <Card>
          <T kind="label" accessibilityRole="header">
            {plan.state === 'added'
              ? 'Added to your plan'
              : plan.state === 'proposed'
                ? 'Add this to your plan?'
                : 'Removed from your plan'}
          </T>
          {plan.items.map((item, index) => (
            <View key={index}>
              {index ? <Line /> : null}
              <View style={styles.item}>
                <View style={styles.tile}>
                  <Icon name={item.kind === 'task' ? 'tasks' : 'calendar'} size={19} />
                </View>
                <View style={{ flex: 1 }}>
                  <T kind="item">{item.title}</T>
                  {item.date ? (
                    <T kind="small">
                      {[
                        item.repeat ? daysText(item.repeat.days) : dayLabel(item.date, now),
                        item.time,
                        item.repeat ? 'until ' + dayLabel(item.repeat.until, now) : '',
                      ]
                        .filter(Boolean)
                        .join(', ')}
                    </T>
                  ) : null}
                </View>
              </View>
            </View>
          ))}
          {plan.state === 'proposed' ? (
            <Button
              label="Add"
              style={{ alignSelf: 'flex-end' }}
              onPress={() =>
                void store.update((next) => acceptPlan(next, roomId, message.id, new Date()))
              }
            />
          ) : null}
          {plan.state === 'added' && planStands(workspace, plan) ? (
            <Button
              label="Undo"
              kind="ghost"
              style={{ alignSelf: 'flex-start', paddingHorizontal: 4 }}
              onPress={() => void store.update((next) => undoPlan(next, roomId, message.id))}
            />
          ) : null}
        </Card>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  thread: { flexGrow: 1, padding: 18, gap: 14 },
  named: { color: colors.inverse, fontWeight: '700', backgroundColor: 'rgba(0, 0, 0, 0.1)' },
  composer: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 14 },
  speaker: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  mine: {
    alignSelf: 'flex-end',
    maxWidth: '85%',
    paddingVertical: 11,
    paddingHorizontal: 15,
    borderRadius: 20,
    borderBottomRightRadius: 6,
    backgroundColor: colors.solid,
  },
  tile: {
    width: 36,
    height: 36,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.soft,
  },
  item: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
});
